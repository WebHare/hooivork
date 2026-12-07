/* Tests for the diffs of edit tool calls (server/tooldiff.ts) */

import assert from "node:assert/strict";
import { test } from "node:test";
import { diffLines, getToolDiff, maxDiffLines, renderToolDiff } from "../src/server/tooldiff.ts";

const show = (lines: ReturnType<typeof diffLines>) => lines.map(line => ({ add: "+", del: "-", same: " ", sep: "~" })[line.kind] + line.text);

test("diffLines keeps common lines and puts removed lines before added ones", () => {
  assert.deepEqual(show(diffLines("a\nb\nc\nd", "a\nx\nc\nd\ne")), [" a", "-b", "+x", " c", " d", "+e"]);
  assert.deepEqual(show(diffLines("", "new\n")), ["+new"]);
  assert.deepEqual(show(diffLines("gone", "")), ["-gone"]);
  assert.deepEqual(show(diffLines("same", "same")), [" same"]);
});

test("diffLines gives up on common lines in a very large change, but still shows all of it", () => {
  const a = Array.from({ length: 600 }, (_, idx) => `a${idx}`).join("\n");
  const b = Array.from({ length: 600 }, (_, idx) => `b${idx}`).join("\n");
  const lines = diffLines(a, b);
  assert.equal(lines.filter(line => line.kind === "del").length, 600);
  assert.equal(lines.filter(line => line.kind === "add").length, 600);
});

test("getToolDiff understands Edit, MultiEdit and Write, and nothing else", () => {
  assert.deepEqual(getToolDiff("Edit", { old_string: "a", new_string: "b" }), { lines: [{ kind: "del", text: "a" }, { kind: "add", text: "b" }], added: 1, removed: 1, replaceAll: false });
  const multi = getToolDiff("MultiEdit", { edits: [{ old_string: "a", new_string: "b" }, { old_string: "c", new_string: "c\nd" }] })!;
  assert.deepEqual(show(multi.lines), ["-a", "+b", "~", " c", "+d"]);
  assert.deepEqual([multi.added, multi.removed], [2, 1]);
  assert.deepEqual(show(getToolDiff("Write", { content: "x\ny\n" })!.lines), ["+x", "+y"]);
  assert.equal(getToolDiff("Bash", { command: "ls" }), null);
  assert.equal(getToolDiff("Edit", { old_string: "a" }), null);
  assert.equal(getToolDiff("MultiEdit", { edits: [{ old_string: 1 }] }), null);
});

test("renderToolDiff shows at most maxDiffLines lines, escaped", () => {
  const diff = getToolDiff("Write", { content: Array.from({ length: maxDiffLines + 5 }, (_, idx) => `<${idx}>`).join("\n") })!;
  const html = renderToolDiff(diff);
  assert.equal(html.match(/tool__diffline--add/g)?.length, maxDiffLines);
  assert.match(html, /\+&#60;0&#62;/);
  assert.match(html, /<div class="tool__more">5 more lines<\/div>$/);
});

test("getPatchDiff numbers added and unchanged lines in the file after the edit, and separates hunks", async () => {
  const { getPatchDiff } = await import("../src/server/tooldiff.ts");
  const diff = getPatchDiff([{ oldStart: 5, oldLines: 2, newStart: 6, newLines: 2, lines: [" a", "-b", "+c", "\\ No newline at end of file"] }, { oldStart: 20, oldLines: 0, newStart: 21, newLines: 1, lines: ["+d"] }])!;
  assert.deepEqual(diff.lines, [
    { kind: "same", text: "a", line: 6 }, { kind: "del", text: "b" }, { kind: "add", text: "c", line: 7 },
    { kind: "sep", text: "" }, { kind: "add", text: "d", line: 21 }
  ]);
  assert.deepEqual([diff.added, diff.removed], [2, 1]);
  assert.equal(getPatchDiff([]), null);
});
