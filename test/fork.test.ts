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
const { draftEvents } = await import("../src/server/drafts.ts");
const { updateState, readState, getWorkspace, getConversation, newConversationId } = await import("../src/server/state.ts");

const api = createAPI({
  conversations: { interrupt() {}, isActive: () => false, moveToWorkspace() {}, getLive: () => ({ running: false, background: [], requests: [], transcriptVersion: 0 }), hasRun: () => false } as never,
  terminals: {} as never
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
