/* Tests for what Claude wants after a turn (turnoutcome.ts): parsing the model's answer, and the "question" status
   with a fake classifier. They run against a temporary data folder */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { fakeClaude, init, resultMessage, type Script } from "./fakeclaude.ts";
import { eventually, until } from "./helpers.ts";
import type { Classifier, TurnOutcome } from "../src/server/turnoutcome.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { ConversationRunner } = await import("../src/server/conversations.ts");
const { createAPI } = await import("../src/server/api.ts");
const { createClassifier, parseOutcome } = await import("../src/server/turnoutcome.ts");

test("The model's answer is parsed, and anything unexpected counts as done", () => {
  assert.deepEqual(parseOutcome("QUESTION\nWhich branch to use"), { kind: "question", summary: "Which branch to use" });
  assert.deepEqual(parseOutcome("  **Question**  \n  Log in  to GitLab \n"), { kind: "question", summary: "Log in to GitLab" });
  assert.deepEqual(parseOutcome("QUESTION"), { kind: "question", summary: "" });
  assert.deepEqual(parseOutcome("DONE\n"), { kind: "done", summary: "" });
  assert.deepEqual(parseOutcome(""), { kind: "done", summary: "" });
  assert.deepEqual(parseOutcome("I think the assistant asks a QUESTION"), { kind: "done", summary: "" });
  const long = parseOutcome("QUESTION\n" + "word ".repeat(50));
  assert.ok(long.summary.length <= 80 && long.summary.endsWith("…"));
});

test("The classifier asks a small model without tools, settings or a saved session", async () => {
  const claude = fakeClaude(async function* (): AsyncGenerator<SDKMessage, void> {
    yield { type: "result", subtype: "success", is_error: false, result: "QUESTION\nPick a colour" } as SDKMessage;
  });
  const classify = createClassifier(claude.query);
  assert.deepEqual(await classify("Red or blue?"), { kind: "question", summary: "Pick a colour" });
  const { prompt, options } = claude.turns[0];
  assert.match(prompt, /Red or blue\?/);
  assert.equal(options.model, "haiku");
  assert.deepEqual(options.tools, []);
  assert.deepEqual(options.settingSources, []);
  assert.equal(options.persistSession, false);

  assert.deepEqual(await classify("   "), { kind: "done", summary: "" }, "no message: no need to ask");
  assert.equal(claude.turns.length, 1);
});

/** A classifier that answers from a table, and records what it was asked. `gate` holds it until released */
function fakeClassifier(outcomes: Record<string, TurnOutcome>, gate?: Promise<void>) {
  const asked: string[] = [];
  const classify: Classifier = async text => {
    asked.push(text);
    await gate;
    return outcomes[text] ?? { kind: "done", summary: "" };
  };
  return { classify, asked };
}

async function setup(script: Script, classify: Classifier) {
  const runner = new ConversationRunner({ query: fakeClaude(script).query, classify, stopGraceMs: 50 });
  const api = createAPI({ conversations: runner });
  const workspaceId = await api.addWorkspace({ title: "Test", folders: [{ type: "folder", value: home }] });
  const convId = await api.startConversation({ workspaceId, prompt: "Go" });
  const status = async () => (await api.listConversations({ workspaceId })).find(c => c.id === convId)!;
  const workspace = async () => (await api.listWorkspaces()).find(t => t.id === workspaceId)!;
  return { runner, api, workspaceId, convId, status, workspace };
}

/** Claude answers each prompt with "Answer to <prompt>" */
const echo: Script = async function* (turn) {
  yield init("fake-session-outcome", home);
  yield resultMessage(false, `Answer to ${turn.prompt}`);
};

test("A turn that ends with a question gets the status 'question' until the next turn", async () => {
  const { classify, asked } = fakeClassifier({ "Answer to Go": { kind: "question", summary: "Which branch?" } });
  let release = () => {};
  const gate = new Promise<void>(resolve => release = resolve);
  //The next turn waits, so it still runs when its status is read
  const { runner, api, workspaceId, convId, status, workspace } = await setup(async function* (turn) {
    if (turn.prompt !== "Go")
      await gate;
    yield* echo(turn);
  }, classify);

  await eventually(async () => assert.equal((await status()).status, "question"));
  assert.deepEqual(asked, ["Answer to Go"]);
  assert.equal((await status()).statusLabel, "Has a question");
  assert.equal((await status()).statusDetail, "Which branch?");
  assert.equal((await workspace()).status, "question", "it outranks unread");

  await api.sendMessage({ workspaceId, convId, text: "main" });
  assert.equal((await status()).status, "working");
  release();
  await until(runner, convId, l => !l.running);
  await eventually(async () => assert.deepEqual(asked, ["Answer to Go", "Answer to main"]));
  await eventually(async () => assert.equal((await status()).status, "done"));
  assert.equal((await status()).statusDetail, "");
});

test("The outcome of an older turn is ignored once the next turn started", async () => {
  let release = () => {};
  const gate = new Promise<void>(resolve => release = resolve);
  const { classify, asked } = fakeClassifier({ "Answer to Go": { kind: "question", summary: "Stale" } }, gate);
  const { runner, api, workspaceId, convId, status } = await setup(echo, classify);

  await eventually(async () => assert.equal(asked.length, 1));
  await api.sendMessage({ workspaceId, convId, text: "Next" });
  release();
  await until(runner, convId, l => !l.running);
  await eventually(async () => assert.equal(asked.length, 2));
  await new Promise(resolve => setTimeout(resolve, 50)); //give a wrong update the time to happen
  assert.equal((await status()).status, "done");
});

test("Failed and stopped turns aren't classified", async () => {
  const { classify, asked } = fakeClassifier({});
  let release = () => {};
  const gate = new Promise<void>(resolve => release = resolve);
  const { runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-fail", home);
    if (turn.prompt === "Stop me")
      await gate;
    yield resultMessage(turn.prompt === "Go", "Some text");
  }, classify);

  await until(runner, convId, l => !l.running);
  assert.equal(runner.getLive(convId).error, "Error");
  await api.sendMessage({ workspaceId, convId, text: "Stop me" });
  await api.stopConversation({ workspaceId, convId });
  release();
  await until(runner, convId, l => !l.running);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(asked, []);
});
