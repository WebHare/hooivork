/* The diff of an edit tool call (Edit, MultiEdit, Write), shown when you expand the call in the chat and in the
   conversation's log (chatmodel.ts). See "Diffs of edits" in doc/conversations.md.

   Once the call has its result, the diff comes from the patch Claude Code stored with it (editpatches.ts), with line
   numbers and the lines around the change. Before that, or without a patch, it is made from the call's own input:
   what Claude asked to replace and with what, without line numbers. Either way it shows what this one call changed,
   not the file's state now (that's the Changes panel). */

import { escapeHTML } from "./chatmodel.ts";
import type { PatchHunk } from "./editpatches.ts";
import { renderFileLineLink } from "./filelinks.ts";

export interface DiffLine {
  kind: "add" | "del" | "same" | "sep";
  text: string;
  /** Its number in the file after the edit (added and unchanged lines of a patch) */
  line?: number;
}

export interface ToolDiff {
  lines: DiffLine[];
  added: number;
  removed: number;
  /** Edit with replace_all: every occurrence was replaced */
  replaceAll: boolean;
}

/** How many lines of a diff are shown, the rest is counted in a note */
export const maxDiffLines = 40;

/** Above this many line pairs we don't look for common lines, but show all old lines removed and all new ones added */
const maxDiffWork = 250_000;

function splitLines(text: string) {
  if (!text)
    return [];
  return text.replace(/\n$/, "").split("\n");
}

/** A line diff of two texts, from their longest common subsequence of lines */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText), b = splitLines(newText);
  //Keep a common start and end out of the table
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start])
    ++start;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end])
    ++end;
  const head = a.slice(0, start).map(text => ({ kind: "same" as const, text }));
  const tail = a.slice(a.length - end).map(text => ({ kind: "same" as const, text }));
  const x = a.slice(start, a.length - end), y = b.slice(start, b.length - end);

  const middle: DiffLine[] = [];
  if (x.length * y.length > maxDiffWork) {
    middle.push(...x.map(text => ({ kind: "del" as const, text })), ...y.map(text => ({ kind: "add" as const, text })));
  } else {
    //lcs[i][j]: length of the longest common subsequence of x[i..] and y[j..]
    const lcs = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; --i)
      for (let j = y.length - 1; j >= 0; --j)
        lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        middle.push({ kind: "same", text: x[i] });
        ++i;
        ++j;
      } else if (i < x.length && (j >= y.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
        middle.push({ kind: "del", text: x[i] }); //removed lines before added ones, as diffs usually show them
        ++i;
      } else {
        middle.push({ kind: "add", text: y[j] });
        ++j;
      }
    }
  }
  return [...head, ...middle, ...tail];
}

function count(lines: DiffLine[]) {
  return {
    added: lines.filter(line => line.kind === "add").length,
    removed: lines.filter(line => line.kind === "del").length
  };
}

/** The diff of an edit tool call, from its input. null for other tools, or an input we don't understand */
export function getToolDiff(name: string, input: Record<string, unknown> = {}): ToolDiff | null {
  let lines: DiffLine[];
  if (name === "Edit" && typeof input.old_string === "string" && typeof input.new_string === "string") {
    lines = diffLines(input.old_string, input.new_string);
  } else if (name === "MultiEdit" && Array.isArray(input.edits)) {
    const edits = input.edits as Array<Record<string, unknown>>;
    if (!edits.every(edit => typeof edit?.old_string === "string" && typeof edit?.new_string === "string"))
      return null;
    lines = edits.flatMap((edit, idx) => [...idx ? [{ kind: "sep" as const, text: "" }] : [], ...diffLines(edit.old_string as string, edit.new_string as string)]);
  } else if (name === "Write" && typeof input.content === "string") {
    lines = splitLines(input.content).map(text => ({ kind: "add" as const, text }));
  } else {
    return null;
  }
  return { lines, ...count(lines), replaceAll: name === "Edit" && input.replace_all === true };
}

/** The diff of a patch Claude Code stored with an edit's result. null for a patch without hunks (eg. of a Write that
    created the file: the diff from its input shows all of it) */
export function getPatchDiff(hunks: readonly PatchHunk[], replaceAll = false): ToolDiff | null {
  if (!hunks.length)
    return null;
  const lines: DiffLine[] = [];
  hunks.forEach((hunk, idx) => {
    if (idx)
      lines.push({ kind: "sep", text: "" });
    let line = hunk.newStart;
    for (const text of hunk.lines) {
      if (text.startsWith("+"))
        lines.push({ kind: "add", text: text.slice(1), line: line++ });
      else if (text.startsWith("-"))
        lines.push({ kind: "del", text: text.slice(1) });
      else if (text.startsWith(" ") || text === "")
        lines.push({ kind: "same", text: text.slice(1), line: line++ });
      //else eg. "\ No newline at end of file"
    }
  });
  return { lines, ...count(lines), replaceAll };
}

/** "+3 −1" after the line of an edit call */
export function renderDiffStat(diff: ToolDiff) {
  return ` <span class="tool__stat">`
    + (diff.added ? `<span class="tool__added">+${diff.added}</span>` : "")
    + (diff.added && diff.removed ? " " : "")
    + (diff.removed ? `<span class="tool__removed">−${diff.removed}</span>` : "")
    + `</span>`;
}

const prefixes = { add: "+", del: "-", same: " ", sep: "" };

/** The number of a line in the gutter: a link that opens `file` at that line, if the file is known (it is in a work
    folder) */
function renderLineNumber(line: number | undefined, file: string | null) {
  if (!line)
    return `<span class="tool__diffno"></span>`;
  return `<span class="tool__diffno">${file ? renderFileLineLink(file, line, String(line)) : line}</span>`;
}

/** The diff, at most maxDiffLines lines, with a note on what was left out. A diff from a patch has the line numbers
    in a gutter, linked to `file` */
export function renderToolDiff(diff: ToolDiff, file: string | null = null) {
  const shown = diff.lines.slice(0, maxDiffLines);
  const hidden = diff.lines.length - shown.length;
  const numbered = diff.lines.some(line => line.line);
  const gutter = (line?: number) => numbered ? renderLineNumber(line, file) : "";
  return `<div class="tool__diff">`
    + (diff.replaceAll ? `<div class="tool__diffnote">Every occurrence</div>` : "")
    + shown.map(line => line.kind === "sep"
      ? `<div class="tool__diffline tool__diffline--sep">${gutter()}⋯</div>`
      : `<div class="tool__diffline tool__diffline--${line.kind}">${gutter(line.line)}${prefixes[line.kind]}${escapeHTML(line.text)}</div>`).join("")
    + `</div>`
    + (hidden ? `<div class="tool__more">${hidden === 1 ? "1 more line" : `${hidden} more lines`}</div>` : "");
}
