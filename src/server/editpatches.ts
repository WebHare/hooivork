/* The patches of edit tool calls, as Claude Code stores them in the transcript: each Edit, MultiEdit or Write result
   has a `toolUseResult` with a `structuredPatch` (hunks with line numbers and the lines around the change). The SDK's
   getSessionMessages() leaves `toolUseResult` out, so the transcript file is read here too, and the patches are put
   on the messages by their uuid (see readTranscript and readSubagentTranscripts in chatmodel.ts). A subagent's
   transcript is a file of its own. See "Diffs of edits" in doc/conversations.md */

import { createReadStream } from "node:fs";
import { access, readdir } from "node:fs/promises";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { getDefaultConfigDir } from "./claude.ts";

/** A hunk of a patch, as Claude Code writes it: its lines start with " ", "-" or "+" */
export interface PatchHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

/** The patches of the tool calls a transcript entry has the results of, by tool call id */
export type EditPatches = Record<string, PatchHunk[]>;

/** Where Claude Code keeps the transcripts of an account. `configDir`: the account's configuration folder
    (Conversation.claudeConfigDir), undefined for the default account. Not process.env.CLAUDE_CONFIG_DIR: that changes
    while the SDK reads the transcripts of another account (see inConfigDir in accounts.ts) */
function getProjectsDir(configDir: string | undefined) {
  return path.join(configDir ?? getDefaultConfigDir(), "projects");
}

/** Transcript files found by scanning, by session id: a session's file doesn't move */
const foundFiles = new Map<string, string>();

/** The transcript file of a session: in the folder Claude Code names after the working folder, or else in any project
    folder (eg. when the name of the working folder is too long and Claude Code shortened it). null if there is none */
export async function findTranscriptFile(sessionId: string, cwd: string, configDir?: string): Promise<string | null> {
  if (!/^[\w-]+$/.test(sessionId))
    return null;
  const projects = getProjectsDir(configDir);
  const direct = path.join(projects, cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
  for (const file of [direct, foundFiles.get(sessionId)])
    if (file && await access(file).then(() => true, () => false))
      return file;
  try {
    for (const folder of await readdir(projects)) {
      const file = path.join(projects, folder, `${sessionId}.jsonl`);
      if (await access(file).then(() => true, () => false)) {
        foundFiles.set(sessionId, file);
        return file;
      }
    }
  } catch {
    //no projects folder
  }
  return null;
}

function isHunk(hunk: unknown): hunk is PatchHunk {
  const h = hunk as PatchHunk;
  return typeof h?.oldStart === "number" && typeof h.newStart === "number" && Array.isArray(h.lines) && h.lines.every(line => typeof line === "string");
}

/** The transcript file of one of a session's subagents: Claude Code keeps it next to the session's own, in
    `<session id>/subagents/agent-<agent id>.jsonl`. null if the session has no transcript (yet) */
export async function findSubagentTranscriptFile(sessionId: string, agentId: string, cwd: string, configDir?: string): Promise<string | null> {
  if (!/^[\w-]+$/.test(agentId))
    return null;
  const file = await findTranscriptFile(sessionId, cwd, configDir);
  return file && path.join(path.dirname(file), sessionId, "subagents", `agent-${agentId}.jsonl`);
}

/** The edit patches in a session's transcript (or with `agentId`, in the transcript of that subagent of the session),
    by the uuid of the entry with the result. Only the patches are kept, not the rest of `toolUseResult` (which has the
    whole file, before the edit) */
export async function readEditPatches(sessionId: string, cwd: string, configDir?: string, agentId?: string): Promise<Map<string, EditPatches>> {
  const patches = new Map<string, EditPatches>();
  const file = agentId === undefined ? await findTranscriptFile(sessionId, cwd, configDir) : await findSubagentTranscriptFile(sessionId, agentId, cwd, configDir);
  if (!file)
    return patches;
  try {
    const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.includes(`"structuredPatch"`))
        continue;
      try {
        const entry = JSON.parse(line) as { uuid?: unknown; message?: { content?: unknown }; toolUseResult?: { structuredPatch?: unknown } };
        const hunks = entry.toolUseResult?.structuredPatch;
        const results = Array.isArray(entry.message?.content) ? (entry.message.content as Array<{ type?: unknown; tool_use_id?: unknown }>).filter(block => block?.type === "tool_result") : [];
        //An entry has one toolUseResult: only tell which call it belongs to when the entry has one result
        if (typeof entry.uuid !== "string" || results.length !== 1 || typeof results[0].tool_use_id !== "string" || !Array.isArray(hunks) || !hunks.every(isHunk))
          continue;
        patches.set(entry.uuid, { [results[0].tool_use_id]: hunks });
      } catch {
        //a line that is still being written, or isn't JSON
      }
    }
  } catch {
    //unreadable: the diffs from the tool calls' input are shown then
  }
  return patches;
}
