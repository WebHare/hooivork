/* Tests for forking a conversation at one of your messages, through the API. The transcripts are written in Claude
   Code's own format into a temporary CLAUDE_CONFIG_DIR, where the SDK reads and forks them */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
const configDir = mkdtempSync(path.join(os.tmpdir(), "hooivork-fork-"));
after(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(configDir, { recursive: true, force: true });
});
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
process.env.CLAUDE_CONFIG_DIR = configDir; //before the SDK is loaded, as it may remember the folder

const { createAPI } = await import("../src/server/api.ts");
const { getChatItems } = await import("../src/server/chatmodel.ts");
const { getResumePrompt } = await import("../src/server/summaryresume.ts");
const { draftEvents } = await import("../src/server/drafts.ts");
const { updateState, readState, getWorkspace, getConversation, newConversationId } = await import("../src/server/state.ts");

const api = createAPI({
  conversations: { interrupt() {}, isActive: () => false, moveToWorkspace() {}, getLive: () => ({ running: false, background: [], requests: [], transcriptVersion: 0 }), hasRun: () => false } as never
});

const cwd = "/work/project";

/** Write a transcript of `entries` (chained by parentUuid), returns its session id */
function writeTranscript(entries: Array<Record<string, unknown>>) {
  const sessionId = crypto.randomUUID();
  const folder = path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(folder, { recursive: true });
  let parentUuid: string | null = null;
  const lines = entries.map((entry, idx) => {
    const uuid = crypto.randomUUID();
    const line = { parentUuid, isSidechain: false, sessionId, cwd, uuid, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, idx)).toISOString(), userType: "external", ...entry };
    parentUuid = uuid;
    return JSON.stringify(line);
  });
  writeFileSync(path.join(folder, `${sessionId}.jsonl`), lines.join("\n") + "\n");
  return sessionId;
}

const user = (text: string) => ({ type: "user", message: { role: "user", content: text }, origin: { kind: "human" } });
const assistant = (text: string) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });

async function addConversation(workspaceId: string, sessionId: string) {
  const id = newConversationId();
  await updateState(state => {
    getWorkspace(state, workspaceId).conversations.push({ id, sessionId, name: "Original", prompt: "first question", started: new Date().toISOString(), startFolder: cwd, cwd, permissionMode: "plan", model: "opus" });
  });
  return id;
}

test("forking at a message copies the history before it, and puts the message in the fork's message box", async () => {
  const workspaceId = await api.addWorkspace({ title: "Fork", folders: [{ type: "folder", value: home }] });
  const sessionId = writeTranscript([user("first question"), assistant("first answer"), user("second question"), assistant("second answer"), user("third")]);
  const convId = await addConversation(workspaceId, sessionId);
  const items = await api.getChat({ workspaceId, convId });
  const second = items.items.find(item => item.html === "second question")!;
  assert.ok(second.messageId, "your messages can be forked from");
  assert.equal(items.items.find(item => item.role === "assistant")!.messageId, undefined, "Claude's can't");

  const pushed: unknown[] = [];
  const listener = (...args: unknown[]) => pushed.push(args);
  draftEvents.on("set", listener);
  try {
    const forkId = await api.forkConversation({ workspaceId, convId, messageId: second.messageId });
    const fork = getConversation(await readState(), workspaceId, forkId);
    assert.notEqual(fork.sessionId, sessionId);
    assert.equal(fork.name, "Original (fork)");
    assert.deepEqual([fork.cwd, fork.permissionMode, fork.model], [cwd, "plan", "opus"]);

    const forkItems = await getChatItems(fork.sessionId, fork.cwd);
    assert.deepEqual(forkItems.map(item => item.html.replace(/<\/?p>\n?/g, "")), ["first question", "first answer"]);
    assert.deepEqual((await api.getDrafts({ workspaceId }))[forkId], { text: "second question", selectionStart: 15, selectionEnd: 15, selectionDirection: "none" });
    assert.deepEqual(pushed, [[workspaceId, forkId, { text: "second question", selectionStart: 15, selectionEnd: 15, selectionDirection: "none" }]]);

    //The original is unchanged
    assert.equal((await getChatItems(sessionId, cwd)).length, 5);
  } finally {
    draftEvents.off("set", listener);
  }
});

test("forking at the first message starts without history", async () => {
  const workspaceId = await api.addWorkspace({ title: "Fork first", folders: [{ type: "folder", value: home }] });
  const sessionId = writeTranscript([user("first question"), assistant("first answer")]);
  const convId = await addConversation(workspaceId, sessionId);
  const first = (await api.getChat({ workspaceId, convId })).items[0];
  const forkId = await api.forkConversation({ workspaceId, convId, messageId: first.messageId! });
  const fork = getConversation(await readState(), workspaceId, forkId);
  assert.equal(fork.sessionId, "");
  assert.equal(fork.prompt, "", "nothing shown as pending in the empty chat");
  assert.deepEqual((await api.getChat({ workspaceId, convId: forkId })).items, []);
  assert.equal((await api.getDrafts({ workspaceId }))[forkId].text, "first question");
});

test("only messages you typed can be forked from", async () => {
  const workspaceId = await api.addWorkspace({ title: "Fork refused", folders: [{ type: "folder", value: home }] });
  const sessionId = writeTranscript([user("hello"), assistant("hi"), { type: "user", message: { role: "user", content: "<task-notification>x</task-notification>" }, origin: { kind: "task-notification" } }]);
  const convId = await addConversation(workspaceId, sessionId);
  const items = (await api.getChat({ workspaceId, convId })).items;
  await assert.rejects(api.forkConversation({ workspaceId, convId, messageId: "nope" }), /can't be forked/);
  await assert.rejects(api.forkConversation({ workspaceId, convId, messageId: items[1].key.slice(0, -"-0".length) }), /can't be forked/);
  assert.equal(items[2].messageId, undefined, "a notice can't be forked from");
});

test("a fork of a conversation that was resumed after a summary keeps its history, also when forked from before it", async () => {
  const workspaceId = await api.addWorkspace({ title: "Fork resumed", folders: [{ type: "folder", value: home }] });
  const sessions: string[] = [
    writeTranscript([user("q1"), assistant("a1"), user("q2"), assistant("a2")]),
    writeTranscript([user(getResumePrompt("summary one")), assistant("recap one"), user("q3"), assistant("a3")]),
    writeTranscript([user(getResumePrompt("summary two")), assistant("recap two"), user("q4"), assistant("a4")])
  ];
  const convId = await addConversation(workspaceId, sessions[2]);
  const usage = (costUsd: number) => ({ responses: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd });
  const resumes = [0, 1].map(idx => ({ at: `2026-01-0${idx + 1}T00:00:00.000Z`, sessionId: sessions[idx], before: usage(idx + 1), model: "haiku", summary: usage(0.1) }));
  await updateState(state => { getConversation(state, workspaceId, convId).summaryResumes = resumes; });

  const describe = (items: Array<{ role: string; html: string }>) => items.map(item => item.role === "summary" ? /summary (one|two)/.exec(item.html)![0] : item.html.replace(/<\/?p>\n?/g, ""));
  const original = (await api.getChat({ workspaceId, convId })).items;
  const all = ["q1", "a1", "q2", "a2", "summary one", "recap one", "q3", "a3", "summary two", "recap two", "q4", "a4"];
  assert.deepEqual(describe(original), all);

  for (const [question, resumed, context] of [["q2", 0, ["q1", "a1"]], ["q3", 1, ["summary one", "recap one"]], ["q4", 2, ["summary two", "recap two"]]] as const) {
    const messageId = original.find(item => item.html === question)!.messageId!;
    const forkId = await api.forkConversation({ workspaceId, convId, messageId });
    const fork = getConversation(await readState(), workspaceId, forkId);
    assert.ok(!sessions.includes(fork.sessionId), "a session of its own");
    assert.deepEqual(fork.summaryResumes ?? [], resumes.slice(0, resumed));
    assert.deepEqual(describe((await api.getChat({ workspaceId, convId: forkId })).items), all.slice(0, all.indexOf(question)), `the history before ${question}`);
    assert.deepEqual(describe(await getChatItems(fork.sessionId, fork.cwd)), context, "Claude's context");
    assert.equal((await api.getDrafts({ workspaceId }))[forkId].text, question);
  }

  //A fork can be forked again, from its shared history
  const q3 = original.find(item => item.html === "q3")!.messageId!;
  const forkId = await api.forkConversation({ workspaceId, convId, messageId: original.find(item => item.html === "q4")!.messageId! });
  const again = await api.forkConversation({ workspaceId, convId: forkId, messageId: q3 });
  assert.deepEqual(describe((await api.getChat({ workspaceId, convId: again })).items), all.slice(0, 6));

  const step = original.find(item => item.role === "summary")!;
  assert.equal(step.messageId, undefined);
  await assert.rejects(api.forkConversation({ workspaceId, convId, messageId: step.key.replace(/-0$/, "") }), /can't be forked/);
  assert.deepEqual(describe((await api.getChat({ workspaceId, convId })).items), all, "the original is unchanged");
});
