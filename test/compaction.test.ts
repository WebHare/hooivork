/* Tests for conversations Claude Code compacted: the chat keeps what came before. The transcripts are written in
   Claude Code's own format into a temporary CLAUDE_CONFIG_DIR */

import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const configDir = mkdtempSync(path.join(os.tmpdir(), "hooivork-compaction-"));
after(() => rmSync(configDir, { recursive: true, force: true }));
process.env.CLAUDE_CONFIG_DIR = configDir; //before the SDK is loaded, as it may remember the folder

const { findForkPoint, getChatItems, readTranscript, readWholeTranscript } = await import("../src/server/chatmodel.ts");
const { getCompactionSummary, sinceCompaction } = await import("../src/server/compaction.ts");
const { forkSession } = await import("../src/server/accounts.ts");
const { getTurnUsage } = await import("../src/server/turnusage.ts");

const cwd = "/work/project";
const folder = path.join(configDir, "projects", "-work-project");

/** A transcript to add entries to, each following the one before it. Entries get their uuid from `id` */
class Transcript {
  sessionId = crypto.randomUUID();
  file = path.join(folder, `${this.sessionId}.jsonl`);
  ids = new Map<string, string>();
  last: string | null = null;
  count = 0;

  constructor() {
    mkdirSync(folder, { recursive: true });
    writeFileSync(this.file, "");
  }

  add(id: string, entry: Record<string, unknown>) {
    const uuid = crypto.randomUUID();
    this.ids.set(id, uuid);
    const timestamp = new Date(Date.UTC(2026, 0, 1, 0, 0, this.count++)).toISOString();
    appendFileSync(this.file, JSON.stringify({ parentUuid: this.last, isSidechain: false, sessionId: this.sessionId, cwd, uuid, timestamp, userType: "external", ...entry }) + "\n");
    this.last = uuid;
  }

  user(id: string, content: unknown) {
    this.add(id, { type: "user", message: { role: "user", content } });
  }

  assistant(id: string, content: unknown[], stopReason = "end_turn") {
    this.add(id, { type: "assistant", message: { id: `msg_${id}`, role: "assistant", model: "claude-opus-5-5", stop_reason: stopReason, usage: { input_tokens: 10, output_tokens: 5 }, content } });
  }

  /** As Claude Code does it: a boundary without parent, and the summary. It keeps the entries `kept` in the context */
  compact(summary: string, kept: string[], trigger = "auto") {
    const tail = this.last;
    const uuids = kept.map(id => this.ids.get(id)!);
    const anchorUuid = crypto.randomUUID();
    this.add("boundary", {
      type: "system", subtype: "compact_boundary", content: "Conversation compacted", parentUuid: null, logicalParentUuid: tail,
      compactMetadata: { trigger, preTokens: 375_329, postTokens: 29_424, ...uuids.length ? { preservedSegment: { headUuid: uuids[0], anchorUuid, tailUuid: uuids.at(-1) }, preservedMessages: { anchorUuid, uuids, allUuids: uuids } } : {} }
    });
    this.add("summary", {
      type: "user", uuid: anchorUuid, isCompactSummary: true, isVisibleInTranscriptOnly: true,
      message: { role: "user", content: `This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\n<system-reminder>\n<tools-used-before-summary>Bash</tools-used-before-summary>\n</system-reminder>\n\n${summary}\n\nIf you need specific details from before compaction, read the full transcript at: /x.jsonl\nContinue the conversation from where it left off.` }
    });
    this.last = anchorUuid;
  }
}

const text = (value: string) => [{ type: "text", text: value }];
const plain = (html: string) => html.replace(/<[^>]*>/g, "").trim();

function writeCompacted() {
  const transcript = new Transcript;
  transcript.user("q1", "first question");
  transcript.assistant("a1", text("first answer"));
  transcript.user("q2", "second question");
  transcript.assistant("call", [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }], "tool_use");
  transcript.user("result", [{ type: "tool_result", tool_use_id: "toolu_1", content: "file.txt" }]);
  transcript.compact("## Goal\nShip it", ["call", "result"]);
  transcript.assistant("a2", text("second answer"));
  return transcript;
}

test("the chat keeps what was compacted, with each compaction as a step", async () => {
  const transcript = writeCompacted();
  let items = await getChatItems(transcript.sessionId, cwd);
  assert.deepEqual(items.map(item => item.role), ["user", "assistant", "user", "tool", "summary", "assistant"], "the kept tool call is there once");
  assert.match(items[3].html, /file\.txt/);
  assert.match(items[4].html, /^<details class="chat-summary"><summary><span class="tool__name">Compacted by Claude Code<\/span> <span class="chat-summary__context">context 375k → 29k tokens<\/span><\/summary>/);
  assert.match(items[4].html, /<div class="chat-summary__text"><h2>Goal<\/h2>\n<p>Ship it<\/p>\n<\/div><\/details>$/, "without the instructions around it");

  //It goes on, and is compacted again: what was read before is kept up to date
  transcript.user("q3", "third question");
  transcript.assistant("a3", text("third answer"));
  transcript.compact("All done", [], "manual");
  transcript.user("q4", "fourth question");
  items = await getChatItems(transcript.sessionId, cwd);
  assert.deepEqual(items.map(item => item.role), ["user", "assistant", "user", "tool", "summary", "assistant", "user", "assistant", "summary", "user"]);
  assert.doesNotMatch(items[8].html, /by itself/, "asked for with /compact");
  assert.deepEqual(items.filter(item => item.messageId).map(item => plain(item.html)), ["first question", "second question", "third question", "fourth question"], "your messages can be forked from, the steps can't");
});

test("a message from before a compaction can be forked from, with the context Claude had then", async () => {
  const transcript = writeCompacted();
  transcript.user("q3", "third question");
  transcript.assistant("a3", text("third answer"));
  transcript.compact("All done", [], "manual");
  transcript.user("q4", "fourth question");
  const fork = async (id: string) => {
    const point = await findForkPoint({ sessionId: transcript.sessionId, cwd }, transcript.ids.get(id)!);
    const { sessionId } = await forkSession(transcript.sessionId, { dir: cwd, upToMessageId: point.previousId! }, undefined);
    return { text: point.text, roles: (await getChatItems(sessionId, cwd)).map(item => item.role), context: (await readTranscript(sessionId, cwd)).length };
  };
  const q2 = ["user", "assistant"];
  const q3 = [...q2, "user", "tool", "summary", "assistant"];
  assert.deepEqual(await fork("q2"), { text: "second question", roles: q2, context: 2 }, "before the first: the original messages");
  assert.deepEqual(await fork("q3"), { text: "third question", roles: q3, context: 4 }, "between: the first summary, the kept messages and the answer");
  assert.deepEqual(await fork("q4"), { text: "fourth question", roles: [...q3, "user", "assistant", "summary"], context: 1 }, "right after the second: its summary");

  assert.equal((await findForkPoint({ sessionId: transcript.sessionId, cwd }, transcript.ids.get("q1")!)).previousId, null);
  const step = (await readWholeTranscript(transcript.sessionId, cwd)).find(msg => msg.compaction)!;
  await assert.rejects(findForkPoint({ sessionId: transcript.sessionId, cwd }, step.uuid!), /can't be forked from/);
});

test("a compaction doesn't end the turn or restart its usage", async () => {
  const { sessionId } = writeCompacted();
  const whole = await readWholeTranscript(sessionId, cwd);
  assert.deepEqual(getTurnUsage(whole).map(({ turn, total }) => [turn.responses, total.responses]), [[1, 1], [2, 3]]);
  assert.equal(sinceCompaction(whole).length, 2, "the summary and the answer after it");
  assert.equal((await readTranscript(sessionId, cwd)).length, 4, "Claude's context: also the kept messages");
});

test("a transcript that only mentions a compaction wasn't compacted", async () => {
  const transcript = new Transcript;
  transcript.user("q1", `what is "subtype":"compact_boundary"?`);
  const items = await getChatItems(transcript.sessionId, cwd);
  assert.deepEqual(items.map(item => [item.role, Boolean(item.messageId)]), [["user", true]]);
});

test("a summary in a form that isn't recognized is shown whole", () => {
  assert.equal(getCompactionSummary("Something else\n\nwith text"), "Something else\n\nwith text");
});
