/* Tests for blockers (blockers.ts): /blocked, proposals, the checks with a fake query(), the backoff, the maximum
   number of checks, the history and the statuses. They run against a temporary data folder */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { fakeClaude, init, resultMessage, type Script } from "./fakeclaude.ts";
import { eventually, until } from "./helpers.ts";
import type { QueryFunction } from "../src/server/conversations.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { ConversationRunner } = await import("../src/server/conversations.ts");
const { createAPI } = await import("../src/server/api.ts");
const blockers = await import("../src/server/blockers.ts");
const { BlockerRunner, addBlocker, parseCheckAnswer, makeBlocker } = blockers;
const { updateState, findConversation, readState } = await import("../src/server/state.ts");
const { updateSettings } = await import("../src/server/settings.ts");
const { getBlockerDir } = await import("../src/server/config.ts");

const echo: Script = async function* (turn) {
  yield init(`fake-session-${Math.random()}`, home);
  yield resultMessage(false, `Answer to ${turn.prompt}`);
};

/** A fake check: answers each check with the next of `answers`, and records the prompts and options */
function fakeCheck(answers: string[]) {
  const calls: Array<{ prompt: string; options: Options }> = [];
  const query: QueryFunction = ({ prompt, options }) => {
    calls.push({ prompt: String(prompt), options });
    const answer = answers.shift() ?? "BLOCKED\nnothing yet";
    return (async function* (): AsyncGenerator<SDKMessage> {
      yield { type: "assistant", uuid: "a1", parent_tool_use_id: null, message: { content: [{ type: "text", text: "Looking…" }] } } as unknown as SDKMessage;
      yield { type: "result", subtype: "success", is_error: false, result: answer, total_cost_usd: 0.002, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5, cache_creation_input_tokens: 1 } } as unknown as SDKMessage;
    })();
  };
  return { query, calls };
}

async function setup(answers: string[] = []) {
  const runner = new ConversationRunner({ query: fakeClaude(echo).query, stopGraceMs: 50 });
  const check = fakeCheck(answers);
  const blockerRunner = new BlockerRunner({ query: check.query });
  const api = createAPI({ conversations: runner, terminals: {} as never, blockers: blockerRunner });
  const workspaceId = await api.addWorkspace({ title: "Test", folders: [{ type: "folder", value: home }] });
  const convId = await api.startConversation({ workspaceId, prompt: "Go" });
  await until(runner, convId, l => !l.running);
  const row = async () => (await api.listConversations({ workspaceId })).find(c => c.id === convId)!;
  const workspace = async () => (await api.listWorkspaces()).find(t => t.id === workspaceId)!;
  after(() => blockerRunner.close());
  return { runner, blockerRunner, api, workspaceId, convId, row, workspace, check };
}

/** Make a blocker due now */
async function makeDue(convId: string) {
  await updateState(state => {
    for (const b of findConversation(state, convId)!.blockers!)
      b.nextCheck = new Date(Date.now() - 1000).toISOString();
  });
}

test("/blocked needs a reason", async () => {
  const { api, workspaceId, convId } = await setup();
  await assert.rejects(api.sendMessage({ workspaceId, convId, text: "/blocked" }), /Say what the conversation waits for/);
  await assert.rejects(api.sendMessage({ workspaceId, convId, text: " /blocked \n " }), /Say what the conversation waits for/);
});

test("The answer of a check is parsed; anything else is unknown", () => {
  assert.deepEqual(parseCheckAnswer("RESOLVED\nJan replied: go ahead."), { outcome: "resolved", finding: "Jan replied: go ahead." });
  assert.deepEqual(parseCheckAnswer("I looked at the MR.\n\n**BLOCKED**\nThe pipeline still runs."), { outcome: "blocked", finding: "The pipeline still runs." });
  assert.equal(parseCheckAnswer("UNKNOWN\nNo access").outcome, "unknown");
  assert.equal(parseCheckAnswer("It looks fine to me").outcome, "unknown");
});

test("A new blocker is checked, its intervals are clamped, and a time blocker needs a time", async () => {
  const now = Date.parse("2026-12-02T10:00:00Z");
  const b = await makeBlocker({ summary: "  wait   for #3298 ", kind: "check", checkPrompt: "Look", intervalMinutes: 1, maxIntervalMinutes: 100000 }, false, now);
  assert.equal(b.summary, "wait for #3298");
  assert.equal(b.state, "active");
  assert.equal(b.interval, 5, "at least 5 minutes");
  assert.equal(b.maxInterval, 240, "at most the setting");
  assert.equal(b.nextCheck, "2026-12-02T10:05:00.000Z", "first check after one interval");
  assert.equal((await makeBlocker({ summary: "x", kind: "check", checkPrompt: "Look" }, true, now)).state, "proposed");
  await assert.rejects(makeBlocker({ summary: "x", kind: "check" }, false, now), /check_prompt/);
  await assert.rejects(makeBlocker({ summary: "", kind: "check", checkPrompt: "Look" }, false, now), /summary/);
  await assert.rejects(makeBlocker({ summary: "9:00", kind: "time" }, false, now), /needs first_check_at/);
  const t = await makeBlocker({ summary: "9:00", kind: "time", firstCheckAt: "2026-12-03T09:00:00+01:00" }, false, now);
  assert.equal(t.nextCheck, "2026-12-03T08:00:00.000Z");
  assert.equal(t.checkPrompt, "");
});

test("/blocked lets Claude register an active blocker; otherwise it's a proposal", async () => {
  const { runner, api, workspaceId, convId } = await setup();
  //The fake Claude doesn't call tools: ask the runner as register_blocker does, while the turn runs
  let approved: boolean[] = [];
  const holdScript: Script = async function* (turn) {
    yield init("fake-session-hold", home);
    approved = [runner.approveBlocker(convId), runner.approveBlocker(convId)];
    yield resultMessage(false, `Answer to ${turn.prompt}`);
  };
  //Replace the query of the runner for this turn
  (runner as unknown as { query: QueryFunction }).query = fakeClaude(holdScript).query;
  await api.sendMessage({ workspaceId, convId, text: "/blocked waiting for the pipeline" });
  await until(runner, convId, l => !l.running);
  assert.deepEqual(approved, [true, false], "only the first blocker of the turn is accepted");

  await api.sendMessage({ workspaceId, convId, text: "Something else" });
  await until(runner, convId, l => !l.running);
  assert.deepEqual(approved, [false, false], "without /blocked: a proposal");

  await assert.rejects(api.startConversation({ workspaceId, prompt: "/blocked wait" }), /has started/);
});

test("A proposal makes the conversation wait for you; accepting it makes it Blocked", async () => {
  const { api, workspaceId, convId, row, workspace } = await setup();
  const blocker = await addBlocker(workspaceId, convId, { summary: "wait for CI", kind: "check", checkPrompt: "Look at the pipeline" }, true);
  assert.equal((await row()).status, "question");
  assert.equal((await row()).statusDetail, "accept blocker wait for CI");
  await api.acceptBlocker({ workspaceId, convId, blockerId: blocker.id });
  const r = await row();
  assert.equal(r.status, "blocked");
  assert.equal(r.statusLabel, "Blocked");
  assert.equal(r.statusDetail, "wait for CI");
  assert.equal(r.canArchive, false, "not while it waits for a blocker");
  assert.equal((await workspace()).status, "blocked");
  assert.equal((await workspace()).statusDetail, "wait for CI");

  await addBlocker(workspaceId, convId, { summary: "wait for Jan", kind: "check", checkPrompt: "Look" }, false);
  assert.equal((await row()).statusLabel, "2 blockers");

  //Dismissing rejects a proposal
  await addBlocker(workspaceId, convId, { summary: "maybe", kind: "check", checkPrompt: "Look" }, true);
  assert.equal((await row()).status, "question");
  await api.dismissConversation({ workspaceId, convId });
  assert.equal((await row()).status, "blocked");
  assert.equal((await row()).blockers.length, 2);
});

test("A check that finds it still blocked backs off; a resolved one makes the conversation Unblocked", async () => {
  const { blockerRunner, api, workspaceId, convId, row, workspace, check } = await setup(["BLOCKED\nStill running", "RESOLVED\nThe pipeline passed."]);
  const attention: unknown[] = [];
  const unblocked: string[] = [];
  blockerRunner.on("attention", (_t, _c, a) => attention.push(a));
  blockerRunner.on("unblocked", (_t, c) => unblocked.push(c));
  const blocker = await addBlocker(workspaceId, convId, { summary: "wait for CI", kind: "check", checkPrompt: "Look at pipeline 42", intervalMinutes: 10, maxIntervalMinutes: 30 }, false);
  blockerRunner.start();

  await makeDue(convId);
  blockerRunner.reschedule();
  await eventually(async () => assert.equal((await row()).blockers[0].checks, 1), 2000);
  let b = (await row()).blockers[0];
  assert.equal(b.state, "active");
  assert.equal(b.lastOutcome, "blocked");
  assert.equal(b.lastFinding, "Still running");
  assert.equal(b.interval, 20, "the interval doubled");
  assert.ok(Math.abs(Date.parse(b.nextCheck) - Date.now() - 10 * 60_000) < 5000, "the next check after the interval");
  assert.deepEqual(b.tokens, { input: 100, output: 20, cacheRead: 5, cacheCreation: 1 });
  assert.match(check.calls[0].prompt, /<blocker>wait for CI<\/blocker>/);
  assert.match(check.calls[0].prompt, /Look at pipeline 42/);
  assert.equal(check.calls[0].options.persistSession, false, "no saved session");
  assert.equal(check.calls[0].options.permissionMode, "dontAsk", "never asks for permission");
  assert.equal(check.calls[0].options.model, "haiku");
  assert.ok(Array.isArray(check.calls[0].options.tools) && !check.calls[0].options.tools.includes("Edit"), "only the built-in tools that read, and Bash");
  assert.ok(check.calls[0].options.hooks?.PreToolUse?.some(m => !m.matcher), "a hook decides about every tool");

  await makeDue(convId);
  blockerRunner.reschedule();
  await eventually(async () => assert.equal((await row()).status, "unblocked"), 2000);
  b = (await row()).blockers[0];
  assert.equal(b.state, "resolved");
  assert.equal(b.checks, 2);
  assert.equal(b.tokens.input, 200, "the tokens add up");
  assert.ok(Math.abs(b.costUsd - 0.004) < 1e-9);
  assert.match(b.continueMessage, /The blocker "wait for CI" is resolved: The pipeline passed\./);
  assert.equal((await row()).statusLabel, "Unblocked");
  assert.equal((await workspace()).status, "unblocked");
  assert.deepEqual(unblocked, [convId]);
  assert.deepEqual(attention, [{ kind: "unblocked", text: "Unblocked: wait for CI (The pipeline passed.)" }]);
  assert.equal((await row()).canDismiss, true);

  //The history: newest first, with the outcome; one check as chat items
  const checks = await api.listBlockerChecks({ workspaceId, convId, blockerId: blocker.id });
  assert.deepEqual(checks.map(c => c.outcome), ["resolved", "blocked"]);
  assert.equal(checks[0].tokens.output, 20);
  const items = await api.getBlockerCheck({ workspaceId, convId, blockerId: blocker.id, checkId: checks[1].id });
  assert.equal(items[0].role, "user");
  assert.match(items[0].html, /Look at pipeline 42/);
  assert.ok(items.some(item => item.role === "assistant" && item.html.includes("Looking…")));
  assert.match(items.at(-1)!.html, /BLOCKED/);
  await assert.rejects(api.getBlockerCheck({ workspaceId, convId, blockerId: blocker.id, checkId: "../../x" }), /Invalid check id/);

  //You continue it: the blocker is over, and kept for its history
  await api.sendMessage({ workspaceId, convId, text: b.continueMessage });
  await eventually(async () => assert.ok((await row()).blockers[0].handled));
  assert.notEqual((await row()).status, "unblocked");
});

test("A blocker stops after the maximum number of checks, and can be resumed", async () => {
  await updateSettings({ blockerMaxChecks: 2 });
  try {
    const { blockerRunner, api, workspaceId, convId, row } = await setup(["BLOCKED\na", "UNKNOWN\nb", "BLOCKED\nc", "BLOCKED\nd"]);
    const blocker = await addBlocker(workspaceId, convId, { summary: "wait", kind: "check", checkPrompt: "Look" }, false);
    blockerRunner.start();
    for (let i = 1; i <= 2; ++i) {
      await makeDue(convId);
      blockerRunner.reschedule();
      await eventually(async () => assert.equal((await row()).blockers[0].checks, i), 2000);
    }
    const r = await row();
    assert.equal(r.blockers[0].state, "stopped");
    assert.equal(r.status, "unblocked");
    assert.equal(r.statusLabel, "Blocker stopped");
    //Resuming checks right away, as many times as at the start
    await api.resumeBlocker({ workspaceId, convId, blockerId: blocker.id });
    await eventually(async () => assert.equal((await row()).blockers[0].checks, 3), 2000);
    assert.equal((await row()).blockers[0].state, "active");
    assert.equal((await row()).blockers[0].checksSinceStart, 1);

    //Check now: outside the schedule, which stays as it is
    const scheduled = (await row()).blockers[0].nextCheck;
    await api.checkBlockerNow({ workspaceId, convId, blockerId: blocker.id });
    await eventually(async () => assert.equal((await row()).blockers[0].checks, 4), 2000);
    assert.equal((await row()).blockers[0].nextCheck, scheduled);
    assert.equal((await row()).blockers[0].state, "stopped", "Check now counts too");
    //Only the newest checks keep their history
    await eventually(async () => assert.equal(readdirSync(getBlockerDir(workspaceId, convId, blocker.id)).length, 2));

    await api.removeBlocker({ workspaceId, convId, blockerId: blocker.id });
    assert.equal((await row()).blockers.length, 0);
    assert.equal(existsSync(getBlockerDir(workspaceId, convId, blocker.id)), false, "its history is removed too");
  } finally {
    await updateSettings({ blockerMaxChecks: 50 });
  }
});

test("A time blocker is resolved when its time comes, without a check", async () => {
  const { blockerRunner, workspaceId, convId, row, check, api } = await setup();
  const blocker = await addBlocker(workspaceId, convId, { summary: "wait until 9:00", kind: "time", firstCheckInMinutes: 60 }, false);
  await assert.rejects(api.checkBlockerNow({ workspaceId, convId, blockerId: blocker.id }), /waits for a time/);
  blockerRunner.start();
  await makeDue(convId);
  blockerRunner.reschedule();
  await eventually(async () => assert.equal((await row()).status, "unblocked"), 2000);
  assert.equal(check.calls.length, 0);
  assert.match((await row()).blockers[0].lastFinding, /^It is /);
});

test("Removing a conversation removes the history of its blockers", async () => {
  const { blockerRunner, api, workspaceId, convId, row } = await setup(["BLOCKED\nx"]);
  const blocker = await addBlocker(workspaceId, convId, { summary: "wait", kind: "check", checkPrompt: "Look" }, false);
  await blockerRunner.checkNow(workspaceId, convId, blocker.id);
  await eventually(async () => assert.equal((await row()).blockers[0].checks, 1), 2000);
  assert.ok(existsSync(getBlockerDir(workspaceId, convId, blocker.id)));
  await api.removeConversation({ workspaceId, convId });
  assert.equal(existsSync(getBlockerDir(workspaceId, convId, blocker.id)), false);
  assert.equal(findConversation(await readState(), convId), undefined);
});
