/* Tests for notifications: when a Claude conversation wants attention (the runner's "attention" events), and how the
   push server sends them to the browsers. Claude is the fake from
   fakeclaude.ts; they run against a temporary data folder */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import type { ServerMessage } from "../src/shared/protocol.ts";
import type { Attention } from "../src/server/attention.ts";
import type { Classifier } from "../src/server/turnoutcome.ts";
import { colourQuestions, fakeClaude, init, resultMessage, type Script } from "./fakeclaude.ts";
import { eventually, until } from "./helpers.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { ConversationRunner } = await import("../src/server/conversations.ts");
const { PushServer } = await import("../src/server/push.ts");
const { createAPI } = await import("../src/server/api.ts");
const { toSnippet } = await import("../src/server/attention.ts");
const { addBlocker } = await import("../src/server/blockers.ts");

test("A snippet is the start of a message as one line of plain text", () => {
  assert.equal(toSnippet("## Done\n\nI fixed **the bug** in `main.ts`:\n\n- one\n- two"), "Done I fixed the bug in main.ts: one two");
  assert.equal(toSnippet("See [the docs](https://example.com) for __init__ and snake_case"), "See the docs for __init__ and snake_case");
  const long = toSnippet("word ".repeat(100));
  assert.ok(long.length <= 160 && long.endsWith("…"));
});

async function setup(script: Script, classify: Classifier | null = null) {
  const runner = new ConversationRunner({ query: fakeClaude(script).query, classify, stopGraceMs: 50 });
  const api = createAPI({ conversations: runner });
  const workspaceId = await api.addWorkspace({ title: "Notify me", folders: [{ type: "folder", value: home }] });
  const events: Attention[] = [];
  runner.on("attention", (_workspaceId: string, _convId: string, attention: Attention) => events.push(attention));
  return { runner, api, workspaceId, events };
}

/** Claude answers each prompt with "Answer to <prompt>", or fails on "Fail" */
const echo: Script = async function* (turn) {
  yield init("fake-session-notify", home);
  yield resultMessage(turn.prompt === "Fail", `Answer to **${turn.prompt}**`);
};

test("A turn that ends tells it's done, with the start of Claude's final message", async () => {
  const { runner, api, workspaceId, events } = await setup(echo);
  const convId = await api.startConversation({ workspaceId, prompt: "Go" });
  await until(runner, convId, l => !l.running);
  await eventually(async () => assert.deepEqual(events, [{ kind: "done", text: "Done: Answer to Go" }]));
});

test("A failed turn tells about the error", async () => {
  const { runner, api, workspaceId, events } = await setup(echo);
  const convId = await api.startConversation({ workspaceId, prompt: "Fail" });
  await until(runner, convId, l => !l.running);
  await eventually(async () => assert.deepEqual(events, [{ kind: "error", text: "Error: Error" }]));
});

test("After deciding what Claude wants, there is one notification: the question, or done", async () => {
  const classify: Classifier = async text => text.includes("Go") ? { kind: "question", summary: "Which branch?" } : { kind: "done", summary: "" };
  const { runner, api, workspaceId, events } = await setup(echo, classify);
  const convId = await api.startConversation({ workspaceId, prompt: "Go" });
  await until(runner, convId, l => !l.running);
  await eventually(async () => assert.deepEqual(events, [{ kind: "question", text: "Has a question: Which branch?" }]));

  await api.sendMessage({ workspaceId, convId, text: "main" });
  await until(runner, convId, l => !l.running);
  await eventually(async () => assert.equal(events.length, 2));
  assert.deepEqual(events[1], { kind: "done", text: "Done: Answer to main" });
});

test("A turn that proposes a blocker asks to accept it, not a question of its own", async () => {
  let ids: { workspaceId: string; convId: string } | null = null;
  const known = Promise.withResolvers<void>();
  const classify: Classifier = async () => ({ kind: "question", summary: "Accept the blocker first?" });
  const { runner, api, workspaceId, events } = await setup(async function* () {
    yield init("fake-session-propose", home);
    await known.promise;
    await addBlocker(ids!.workspaceId, ids!.convId, { summary: "wait for Anne", kind: "check", checkPrompt: "Look" }, true);
    yield resultMessage(false, "Will you accept the blocker first?");
  }, classify);
  const convId = await api.startConversation({ workspaceId, prompt: "Go" });
  ids = { workspaceId, convId };
  known.resolve();
  await until(runner, convId, l => !l.running);
  await eventually(async () => assert.deepEqual(events, [{ kind: "question", text: "Has a question: accept blocker wait for Anne" }]));
  const conv = (await api.listConversations({ workspaceId })).find(c => c.id === convId)!;
  assert.equal(conv.status, "question");
  assert.equal(conv.question, "", "no question bar next to the proposal's Accept and Reject");
});

test("Questions and permission requests need input; a stopped turn tells nothing", async () => {
  const { runner, api, workspaceId, events } = await setup(async function* (turn) {
    yield init("fake-session-ask", home);
    await turn.ask("AskUserQuestion", colourQuestions);
    await turn.ask("Bash", { command: "npm test" });
    yield resultMessage();
  });
  const convId = await api.startConversation({ workspaceId, prompt: "Go" });
  const asking = await until(runner, convId, l => l.requests.length > 0);
  assert.deepEqual(events, [{ kind: "input", text: "Claude asks: Which colour?" }]);
  runner.answerRequest(convId, asking.requests[0].id, { allow: true, answers: { "Which colour?": "Red" } });

  await until(runner, convId, l => l.requests[0]?.kind === "permission");
  assert.deepEqual(events[1], { kind: "input", text: "Claude wants to use Bash" });
  await api.stopConversation({ workspaceId, convId });
  await until(runner, convId, l => !l.running);
  await new Promise(resolve => setTimeout(resolve, 50)); //give a wrong notification the time to happen
  assert.equal(events.length, 2);
});

test("The push server sends a notification to every browser, with the workspace's and the conversation's names", async () => {
  const { runner, api, workspaceId } = await setup(echo);
  const push = new PushServer({ conversations: runner });
  const browsers = [0, 1].map(() => {
    const socket = Object.assign(new EventEmitter, { OPEN: 1, readyState: 1, sent: [] as ServerMessage[], terminate() { }, send(data: string) { this.sent.push(JSON.parse(data) as ServerMessage); } });
    push.add(socket as never);
    return socket;
  });
  const convId = await api.startConversation({ workspaceId, prompt: "Go", name: "First try" });
  await until(runner, convId, l => !l.running);
  for (const browser of browsers)
    await eventually(async () => assert.deepEqual(browser.sent.filter(m => m.type === "notify"), [
      { type: "notify", workspaceId, convId, kind: "done", title: "Notify me", body: "First try: Done: Answer to Go" }
    ]));
});
