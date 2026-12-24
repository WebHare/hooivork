/* Tests for running conversations, with a scripted fake Claude (see fakeclaude.ts): questions, permission requests,
   stopping and the statuses the API reports. They run against a temporary data folder */

import type { PermissionResult, PermissionUpdate, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { assistantText, backgroundTasks, colourQuestions, fakeClaude, init, promptSuggestion, resultMessage, sessionState, statusMode, streamText, streamThinking, taskProgress, toolResult, type Script } from "./fakeclaude.ts";
import { eventually, FakeViewers, until, type LiveState } from "./helpers.ts";
import type { TitleFunction } from "../src/server/conversations.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { ConversationRunner } = await import("../src/server/conversations.ts");
const { createAPI } = await import("../src/server/api.ts");
const { trackUnread } = await import("../src/server/unread.ts");
const { getConversationFilesDir } = await import("../src/server/config.ts");
const { openQuestionTool } = await import("../src/server/tools.ts");
const { resumeCutOffPrompt } = await import("../src/shared/restart.ts");

/** A runner with a fake Claude running `script`, the API on top of it, and a workspace to start conversations in */
async function setup(script: Script, viewers = new FakeViewers, continueGraceMs?: number, sessionTitle?: TitleFunction, name?: string) {
  const claude = fakeClaude(script);
  const runner = new ConversationRunner({ query: claude.query, stopGraceMs: 50, continueGraceMs, sessionTitle, titlePollMs: 10 });
  trackUnread([runner], viewers);
  const api = createAPI({ conversations: runner });
  const workspaceId = await api.addWorkspace({ title: "Test", folders: [{ type: "folder", value: home }] });
  const convId = await api.startConversation({ workspaceId, prompt: "Go", name });
  const status = async () => (await api.listConversations({ workspaceId })).find(c => c.id === convId)!;
  const workspace = async () => (await api.listWorkspaces()).find(t => t.id === workspaceId)!;
  return { claude, runner, viewers, api, workspaceId, convId, status, workspace };
}

const ended = (live: LiveState) => !live.running;

test("Claude's questions wait for the user's answers", async () => {
  let answer: PermissionResult | undefined;
  const { runner, api, workspaceId, convId, status } = await setup(async function* (turn) {
    yield init("fake-session-1", home);
    answer = await turn.ask("AskUserQuestion", colourQuestions, "toolu_q1");
    yield streamText("Thanks");
    yield resultMessage();
  });

  const live = await until(runner, convId, l => l.requests.length > 0, "the question");
  assert.equal(live.running, true);
  assert.deepEqual(live.requests, [{ kind: "question", id: "toolu_q1", questions: colourQuestions.questions }]);
  assert.equal((await status()).status, "input");
  assert.equal((await status()).statusLabel, "Needs your input");
  assert.equal((await status()).canStop, true);
  assert.equal((await status()).canSend, true, "a message can be sent while Claude works");

  await assert.rejects(api.answerRequest({ workspaceId, convId, requestId: "toolu_q1", allow: true, answers: { "Not asked?": "x" } }), /not one of the questions/);
  assert.equal(runner.getLive(convId).requests.length, 1, "a wrong answer leaves the question open");

  await api.answerRequest({ workspaceId, convId, requestId: "toolu_q1", allow: true, answers: { "Which colour?": "Blue", "Which fruits?": "Apple, kiwi" } });
  await until(runner, convId, ended, "the end of the turn");
  assert.deepEqual(answer, { behavior: "allow", updatedInput: { ...colourQuestions, answers: { "Which colour?": "Blue", "Which fruits?": "Apple, kiwi" } } });
  assert.equal((await status()).status, "done");
  assert.equal(runner.getLive(convId).error, "");

  await assert.rejects(api.answerRequest({ workspaceId, convId, requestId: "toolu_q1", allow: true }), /already been answered/);
});

test("Dismissing the questions denies the tool call", async () => {
  let answer: PermissionResult | undefined;
  const { runner, api, workspaceId, convId } = await setup(async function* (turn) {
    answer = await turn.ask("AskUserQuestion", colourQuestions, "toolu_q2");
    yield resultMessage();
  });
  await until(runner, convId, l => l.requests.length > 0, "the question");
  await api.answerRequest({ workspaceId, convId, requestId: "toolu_q2", allow: false });
  await until(runner, convId, ended);
  assert.equal(answer?.behavior, "deny");
});

test("Other tools get a permission request that can be allowed or denied with a reason", async () => {
  const answers: PermissionResult[] = [];
  const { runner, api, workspaceId, convId } = await setup(async function* (turn) {
    answers.push(await turn.ask("Bash", { command: "npm test" }, "toolu_b1"));
    answers.push(await turn.ask("Bash", { command: "rm -rf /" }, "toolu_b2"));
    yield resultMessage();
  });

  const first = await until(runner, convId, l => l.requests[0]?.id === "toolu_b1", "the first request");
  assert.equal(first.requests[0].kind, "permission");
  assert.match(first.requests[0].kind === "permission" ? first.requests[0].detailHtml : "", /npm test/);
  await api.answerRequest({ workspaceId, convId, requestId: "toolu_b1", allow: true });

  await until(runner, convId, l => l.requests[0]?.id === "toolu_b2", "the second request");
  await api.answerRequest({ workspaceId, convId, requestId: "toolu_b2", allow: false, message: "Certainly not" });
  await until(runner, convId, ended);
  assert.deepEqual(answers, [
    { behavior: "allow", updatedInput: { command: "npm test" } },
    { behavior: "deny", message: "Certainly not" }
  ]);
});

test("Always allow returns Claude Code's suggestions as updatedPermissions", async () => {
  const suggestions: PermissionUpdate[] = [
    { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test:*" }], behavior: "allow", destination: "localSettings" }
  ];
  const answers: PermissionResult[] = [];
  const { runner, api, workspaceId, convId } = await setup(async function* (turn) {
    answers.push(await turn.ask("Bash", { command: "npm test" }, "toolu_a1", suggestions));
    answers.push(await turn.ask("Bash", { command: "npm test" }, "toolu_a2", suggestions));
    answers.push(await turn.ask("Bash", { command: "ls" }, "toolu_a3"));
    yield resultMessage();
  });

  const first = await until(runner, convId, l => l.requests[0]?.id === "toolu_a1", "the first request");
  assert.deepEqual(first.requests[0].kind === "permission" && first.requests[0].alwaysAllow,
    ["Allow Bash(npm test:*) in this folder (.claude/settings.local.json)"]);
  await api.answerRequest({ workspaceId, convId, requestId: "toolu_a1", allow: true, always: true });

  //Plain Allow doesn't apply them
  await until(runner, convId, l => l.requests[0]?.id === "toolu_a2", "the second request");
  await api.answerRequest({ workspaceId, convId, requestId: "toolu_a2", allow: true });

  //Without suggestions there is no Always allow, and asking for it is a plain allow
  const third = await until(runner, convId, l => l.requests[0]?.id === "toolu_a3", "the third request");
  assert.deepEqual(third.requests[0].kind === "permission" && third.requests[0].alwaysAllow, []);
  await api.answerRequest({ workspaceId, convId, requestId: "toolu_a3", allow: true, always: true });
  await until(runner, convId, ended);
  assert.deepEqual(answers, [
    { behavior: "allow", updatedInput: { command: "npm test" }, updatedPermissions: suggestions },
    { behavior: "allow", updatedInput: { command: "npm test" } },
    { behavior: "allow", updatedInput: { command: "ls" } }
  ]);
});

test("Requests made at the same time can be answered in any order", async () => {
  let results: PermissionResult[] = [];
  const { runner, api, workspaceId, convId } = await setup(async function* (turn) {
    results = await Promise.all([turn.ask("Read", { file_path: "/a" }, "toolu_r1"), turn.ask("Read", { file_path: "/b" }, "toolu_r2")]);
    yield resultMessage();
  });
  await until(runner, convId, l => l.requests.length === 2, "both requests");
  await api.answerRequest({ workspaceId, convId, requestId: "toolu_r2", allow: false });
  assert.deepEqual(runner.getLive(convId).requests.map(r => r.id), ["toolu_r1"]);
  await api.answerRequest({ workspaceId, convId, requestId: "toolu_r1", allow: true });
  await until(runner, convId, ended);
  assert.deepEqual(results.map(r => r.behavior), ["allow", "deny"]);
});

test("Stop denies open requests with interrupt, and a stopped turn isn't an error", async () => {
  let answer: PermissionResult | undefined;
  const { runner, api, workspaceId, convId, status } = await setup(async function* (turn) {
    yield init("fake-session-3", home);
    answer = await turn.ask("AskUserQuestion", colourQuestions);
    yield resultMessage(true); //Claude Code reports an interrupted turn as an error result
  });
  await until(runner, convId, l => l.requests.length > 0, "the question");
  await api.stopConversation({ workspaceId, convId });
  await until(runner, convId, ended);
  assert.deepEqual(answer, { behavior: "deny", message: "The user stopped the turn.", interrupt: true });
  assert.equal(runner.getLive(convId).error, "");
  assert.deepEqual(runner.getLive(convId).requests, []);
  assert.equal((await status()).status, "done");
});

test("Stop aborts the turn if Claude doesn't end it after the denial", async () => {
  const { runner, api, workspaceId, convId } = await setup(async function* (turn) {
    await turn.ask("Bash", { command: "sleep 1000" });
    await new Promise(() => {}); //hangs
    yield resultMessage();
  });
  await until(runner, convId, l => l.requests.length > 0, "the request");
  await api.stopConversation({ workspaceId, convId });
  const live = await until(runner, convId, ended, "the abort");
  assert.equal(live.error, "");
});

test("A failing turn ends with an error and clears its requests", async () => {
  const { runner, convId, status } = await setup(async function* (turn) {
    yield init("fake-session-crash", home);
    void turn.ask("Bash", { command: "ls" }); //Claude Code dies while this one is open
    await new Promise(resolve => setTimeout(resolve, 10));
    throw new Error("Claude Code crashed");
  });
  const live = await until(runner, convId, ended);
  assert.equal(live.error, "Claude Code crashed");
  assert.deepEqual(live.requests, []);
  assert.equal((await status()).status, "error");
});

test("The session id and folder Claude reports are stored", async () => {
  const { runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-2", home);
    yield resultMessage();
  });
  await until(runner, convId, ended);
  assert.equal((await api.listConversations({ workspaceId })).find(c => c.id === convId)?.cwd, home);
});

test("The folder stays where the session started when Claude moves elsewhere", async () => {
  //Claude Code keeps the transcript under the folder the session started in. After Claude cd's into a subfolder,
  //the next turn's init reports that subfolder: following it would lose the transcript
  const sub = mkdtempSync(path.join(home, "sub-"));
  const { claude, runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-cd", turn.prompt === "Go" ? home : sub);
    yield resultMessage();
  });
  await until(runner, convId, ended, "the end of the first turn");
  await api.sendMessage({ workspaceId, convId, text: "Again" });
  await until(runner, convId, ended, "the end of the second turn");
  await eventually(async () => assert.equal(claude.turns.length, 2));
  assert.equal((await api.listConversations({ workspaceId })).find(c => c.id === convId)?.cwd, home);

  await api.sendMessage({ workspaceId, convId, text: "Once more" });
  await until(runner, convId, ended, "the end of the third turn");
  assert.equal(claude.turns.at(-1)!.options.cwd, home, "the next turn resumes in the session's folder");
});

test("show_image is allowed without asking", async () => {
  let answer: PermissionResult | undefined;
  const { runner, convId } = await setup(async function* (turn) {
    answer = await turn.ask("mcp__hooivork__show_image", { path: "a.png" });
    yield resultMessage();
  });
  const live = await until(runner, convId, ended);
  assert.deepEqual(answer, { behavior: "allow", updatedInput: { path: "a.png" } });
  assert.deepEqual(live.requests, []);
});

test("The todo tools are allowed without asking", async () => {
  const answers: PermissionResult[] = [];
  const { runner, convId } = await setup(async function* (turn) {
    answers.push(await turn.ask("mcp__hooivork__add_todo", { title: "Deploy" }));
    answers.push(await turn.ask("mcp__hooivork__list_todos", {}));
    yield resultMessage();
  });
  const live = await until(runner, convId, ended);
  assert.deepEqual(answers.map(a => a.behavior), ["allow", "allow"]);
  assert.deepEqual(live.requests, []);
});

test("The work location tool is allowed without asking", async () => {
  let answer: PermissionResult | undefined;
  const { runner, convId } = await setup(async function* (turn) {
    answer = await turn.ask("mcp__hooivork__add_work_location", { folder: "missing" });
    yield resultMessage();
  });
  const live = await until(runner, convId, ended);
  assert.equal(answer?.behavior, "allow");
  assert.deepEqual(live.requests, []);
});

test("about_hooivork tells what the About page shows, without asking", async () => {
  let answer: PermissionResult | undefined;
  const { runner, convId, api } = await setup(async function* (turn) {
    answer = await turn.ask("mcp__hooivork__about_hooivork", {});
    yield resultMessage();
  });
  const live = await until(runner, convId, ended);
  assert.equal(answer?.behavior, "allow");
  assert.deepEqual(live.requests, []);

  const about = await api.getAbout();
  const { aboutTool } = await import("../src/server/tools.ts");
  const result = await aboutTool().handler({}, {});
  assert.deepEqual(result.content, [{
    type: "text",
    text: `Version: ${about.version}\nNode.js: ${process.version}\nData folder: ${home}\nBackend started: ${new Date(about.startedAt).toString()}`
  }]);
});

test("The workspace tools are allowed without asking", async () => {
  const answers: PermissionResult[] = [];
  const { runner, convId } = await setup(async function* (turn) {
    answers.push(await turn.ask("mcp__hooivork__list_workspaces", {}));
    answers.push(await turn.ask("mcp__hooivork__draft_new_conversation", { prompt: "Fix the tests" }));
    yield resultMessage();
  });
  const live = await until(runner, convId, ended);
  assert.deepEqual(answers.map(a => a.behavior), ["allow", "allow"]);
  assert.deepEqual(live.requests, []);
});

test("A turn that ends while nobody looks makes the conversation unread, until someone looks", async () => {
  const { runner, viewers, api, workspaceId, convId, status, workspace } = await setup(async function* () {
    yield init("fake-session-u1", home);
    yield resultMessage();
  });
  await until(runner, convId, ended);
  await eventually(async () => assert.equal((await status()).unread, true));
  assert.equal((await status()).status, "done", "the status itself stays");
  assert.equal((await workspace()).status, "unread");
  assert.equal((await workspace()).statusLabel, "Unread");
  assert.equal((await workspace()).unread, 1);

  viewers.look(convId);
  await eventually(async () => assert.equal((await status()).unread, false));
  assert.equal((await workspace()).status, "done");

  //Sending a message marks it read too
  viewers.seen.clear();
  await api.sendMessage({ workspaceId, convId, text: "Again" });
  await until(runner, convId, ended);
  await eventually(async () => assert.equal((await status()).unread, true));
  await api.sendMessage({ workspaceId, convId, text: "And again" });
  assert.equal((await status()).unread, false);
});

test("A turn that ends while someone looks doesn't make it unread", async () => {
  const viewers = new FakeViewers;
  let release = () => {};
  const gate = new Promise<void>(resolve => release = resolve);
  const { runner, convId, status } = await setup(async function* () {
    yield init("fake-session-u2", home);
    await gate;
    yield resultMessage();
  }, viewers);
  await until(runner, convId, l => l.running);
  viewers.look(convId);
  release();
  await until(runner, convId, ended);
  await new Promise(resolve => setTimeout(resolve, 50)); //give a wrong unread update the time to happen
  assert.equal((await status()).unread, false);
});

test("A workspace shows the most urgent status of its conversations", async () => {
  const releases: Array<() => void> = [];
  const { runner, viewers, api, workspaceId, convId, workspace } = await setup(async function* (turn) {
    yield init(`fake-session-${turn.prompt}`, home);
    if (turn.prompt === "ask")
      await turn.ask("AskUserQuestion", colourQuestions, "toolu_task");
    else if (turn.prompt === "work")
      await new Promise<void>(resolve => releases.push(resolve));
    yield resultMessage();
  });
  await until(runner, convId, ended);
  await eventually(async () => assert.equal((await workspace()).status, "unread"));
  assert.equal((await workspace()).waiting, 1, "an unread conversation waits for you");
  viewers.look(convId);
  await eventually(async () => assert.equal((await workspace()).status, "done"));
  assert.equal((await workspace()).waiting, 0);

  const working = await api.startConversation({ workspaceId, prompt: "work" });
  await until(runner, working, l => l.running);
  assert.equal((await workspace()).status, "working");
  assert.equal((await workspace()).waiting, 0, "a working conversation doesn't wait for you");

  const unread = await api.startConversation({ workspaceId, prompt: "done" });
  await until(runner, unread, ended);
  await eventually(async () => assert.equal((await workspace()).status, "unread"));

  const asking = await api.startConversation({ workspaceId, prompt: "ask" });
  await until(runner, asking, l => l.requests.length > 0);
  assert.equal((await workspace()).status, "input");
  assert.equal((await workspace()).statusLabel, "Needs your input");
  assert.equal((await workspace()).waiting, 2, "the unread conversation and the one asking");

  viewers.look(asking); //looking at the question: its turn won't end unread
  await api.answerRequest({ workspaceId, convId: asking, requestId: "toolu_task", allow: false });
  await until(runner, asking, ended);
  viewers.look(unread);
  await eventually(async () => assert.equal((await workspace()).status, "working"));
  viewers.look(working);
  releases.forEach(release => release());
  await until(runner, working, ended);
  await eventually(async () => assert.equal((await workspace()).status, "done"));
  assert.equal((await workspace()).waiting, 0);
});

test("A workspace without Claude conversations has no status", async () => {
  const runner = new ConversationRunner({ query: fakeClaude(async function* () {}).query });
  const api = createAPI({ conversations: runner });
  const workspaceId = await api.addWorkspace({ title: "Empty", folders: [{ type: "folder", value: home }] });
  assert.equal((await api.listWorkspaces()).find(t => t.id === workspaceId)?.status, "");
});

test("Claude Code's suggestion for the next prompt is kept until the next turn starts", async () => {
  let turns = 0;
  const { claude, runner, api, workspaceId, convId } = await setup(async function* () {
    ++turns;
    yield init("fake-session-suggest", home);
    yield resultMessage(false, "Done");
    if (turns === 1)
      yield promptSuggestion(" Run the tests \n");
  });
  //The suggestion comes after the result, so it may come after the turn ended
  const live = await until(runner, convId, l => ended(l) && Boolean(l.suggestion), "the suggestion");
  assert.equal(live.suggestion, "Run the tests");
  assert.equal(claude.turns[0].options.promptSuggestions, true);

  await api.sendMessage({ workspaceId, convId, text: "Run the tests" });
  assert.equal(runner.getLive(convId).suggestion, "", "a new turn clears the suggestion");
  assert.equal((await until(runner, convId, ended, "the end of the second turn")).suggestion, "");
});

test("Conversations ask for prompt suggestions, forced on, only with the setting promptSuggestions", async () => {
  const { updateSettings } = await import("../src/server/settings.ts");
  const saved = process.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION;
  delete process.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION;
  const { claude, runner, api, workspaceId, convId } = await setup(async function* () {
    yield init("fake-session-suggest", home);
    yield resultMessage(false, "Done");
  });
  try {
    await until(runner, convId, ended, "the end of the first turn");
    assert.equal(claude.turns[0].options.promptSuggestions, true, "on by default");
    assert.equal(claude.turns[0].options.env?.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION, "true");

    await updateSettings({ promptSuggestions: false });
    await api.sendMessage({ workspaceId, convId, text: "Again" });
    await until(runner, convId, ended, "the end of the second turn");
    assert.equal(claude.turns.at(-1)!.options.promptSuggestions, false);
    assert.equal(claude.turns.at(-1)!.options.env?.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION, undefined);
  } finally {
    await updateSettings({ promptSuggestions: true });
    if (saved !== undefined)
      process.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION = saved;
  }
});

test("Conversations ask for summaries of Claude's thinking only with the setting showThinking, from their next turn on", async () => {
  const { updateSettings } = await import("../src/server/settings.ts");
  const { claude, runner, api, workspaceId, convId } = await setup(async function* () {
    yield init("fake-session-thinking", home);
    yield resultMessage(false, "Done");
  });
  try {
    await until(runner, convId, ended, "the end of the first turn");
    assert.deepEqual(claude.turns[0].options.thinking, { type: "adaptive", display: "summarized" }, "on by default");

    await updateSettings({ showThinking: false });
    await api.sendMessage({ workspaceId, convId, text: "Again" });
    await until(runner, convId, ended, "the end of the second turn");
    assert.equal(claude.turns.at(-1)!.options.thinking, undefined, "off: Claude Code's own default");
  } finally {
    await updateSettings({ showThinking: true });
  }
});

test("The summary of Claude's thinking is live while it streams in, until its message is complete", async () => {
  let thought = () => {}, checked = () => {};
  const thoughtDone = new Promise<void>(resolve => thought = resolve);
  const checkedDone = new Promise<void>(resolve => checked = resolve);
  const { runner, convId } = await setup(async function* () {
    yield init("fake-session-thinking-live", home);
    yield streamThinking("I'm checking ");
    yield streamThinking("the tests.");
    await thoughtDone;
    yield assistantText("Done");
    await checkedDone;
    yield resultMessage(false, "Done");
  });
  await until(runner, convId, live => live.partialThinking === "I'm checking the tests.", "the streamed thinking");
  thought();
  await until(runner, convId, live => live.partialThinking === "", "the end of the thinking once the message is complete");
  assert.equal(runner.getLive(convId).running, true);
  checked();
  await until(runner, convId, ended, "the end of the turn");
});

test("Claude gets the other folders of the workspace, as they are at the start of each turn", async () => {
  const extra = mkdtempSync(path.join(home, "extra-"));
  const { claude, runner, api, workspaceId, convId } = await setup(async function* () {
    yield init("fake-session-folders", home);
    yield resultMessage(false, "Done");
  });
  await until(runner, convId, ended, "the end of the first turn");
  assert.equal(claude.turns[0].options.cwd, home);
  assert.deepEqual(claude.turns[0].options.additionalDirectories, []);
  assert.equal(claude.turns[0].options.env?.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD, "1", "Claude reads their CLAUDE.md files too");
  assert.ok(claude.turns[0].options.allowedTools?.includes("mcp__hooivork__restart_hooivork"), "Hooivork's tools are allowed by a rule, so auto mode's classifier doesn't refuse them");
  //Hooivork's own Claude Code plugin, with the skill that tells Claude about Hooivork
  const plugin = claude.turns[0].options.plugins?.[0];
  assert.ok(plugin && plugin.type === "local");
  assert.ok(existsSync(path.join(plugin.path, ".claude-plugin", "plugin.json")));
  assert.match(readFileSync(path.join(plugin.path, "skills", "about", "SKILL.md"), "utf8"), /^---\nname: about\ndescription: /);
  assert.ok(claude.turns[0].options.allowedTools?.includes("Skill(hooivork:about)"), "loading it needs no permission");

  const setFolders = (...values: string[]) => api.updateWorkspace({ workspaceId, title: "Test", folders: values.map(value => ({ type: "folder", value })) });
  await setFolders(home, extra);
  await api.sendMessage({ workspaceId, convId, text: "Again" });
  await until(runner, convId, ended, "the end of the second turn");
  assert.deepEqual(claude.turns.at(-1)!.options.additionalDirectories, [extra]);

  //A new primary folder: the conversation stays where it started, and gets the new primary folder as another one
  await setFolders(extra, home);
  await api.sendMessage({ workspaceId, convId, text: "Once more" });
  await until(runner, convId, ended, "the end of the third turn");
  assert.equal(claude.turns.at(-1)!.options.cwd, home);
  assert.deepEqual(claude.turns.at(-1)!.options.additionalDirectories, [extra]);
  const next = await api.startConversation({ workspaceId, prompt: "New one" });
  await until(runner, next, ended, "the end of the new conversation's turn");
  assert.equal(claude.turns.at(-1)!.options.cwd, extra, "a new conversation starts in the new primary folder");
  assert.deepEqual(claude.turns.at(-1)!.options.additionalDirectories, [home]);
});

/* Background tasks: Claude Code is kept running while they do, so it can still ask the user when it continues by
   itself after one ended (see ClaudeProcess in conversations.ts) */

test("When Claude continues after a background task, its question reaches the user", async () => {
  let release = () => {};
  const taskEnded = new Promise<void>(resolve => release = resolve);
  let answer: PermissionResult | undefined;
  const { claude, runner, workspaceId, convId, api, status, workspace, viewers } = await setup(async function* (turn) {
    yield init("fake-session-bg1", home);
    yield sessionState("running");
    yield backgroundTasks("sleep");
    yield resultMessage(false, "I started the wait");
    yield sessionState("idle");
    //The background task ends, and Claude Code continues by itself
    await taskEnded;
    yield backgroundTasks();
    yield sessionState("running");
    answer = await turn.ask("AskUserQuestion", colourQuestions, "toolu_bg");
    yield assistantText("Blue it is");
    yield resultMessage(false, "Blue it is");
    yield sessionState("idle");
  });

  const first = await until(runner, convId, ended, "the end of the first turn");
  assert.equal(first.error, "");
  assert.equal(claude.inputsEnded[0], false, "Claude Code keeps running for its background task");
  assert.equal((await status()).canSend, true);
  assert.deepEqual(first.background, ["sleep"]);
  assert.equal((await status()).status, "background", "not Done: Claude will come back");
  assert.equal((await status()).statusLabel, "Background task");
  assert.equal((await status()).statusDetail, "sleep");
  //Nobody looked when the turn ended, so it is unread, which counts above a background task. Once read: background
  viewers.look(convId);
  await eventually(async () => assert.equal((await workspace()).status, "background"));

  release();
  const asking = await until(runner, convId, l => l.requests.length > 0, "the question");
  assert.equal(asking.running, true, "continuing is a turn of its own");
  assert.equal(asking.prompt, "", "that the user didn't start");
  await api.answerRequest({ workspaceId, convId, requestId: "toolu_bg", allow: true, answers: { "Which colour?": "Blue" } });
  await until(runner, convId, ended, "the end of the second turn");
  assert.equal(answer?.behavior, "allow");
  await eventually(async () => assert.equal(claude.inputsEnded[0], true, "no background tasks anymore: Claude Code may exit"));
  assert.equal(claude.inputsEnded.length, 1, "it was one Claude Code all along");
  assert.equal((await status()).status, "done");
});

test("A conversation shows how many background tasks run, and Done again once they ended", async () => {
  let release = () => {};
  const taskEnded = new Promise<void>(resolve => release = resolve);
  const { claude, runner, convId, status } = await setup(async function* () {
    yield init("fake-session-bg5", home);
    yield backgroundTasks("build", "watch CI");
    yield resultMessage(false, "Started both");
    await taskEnded;
    yield backgroundTasks();
  }, new FakeViewers, 30);
  await until(runner, convId, ended, "the end of the turn");
  assert.equal((await status()).statusLabel, "2 background tasks");
  assert.equal((await status()).statusDetail, "build; watch CI");
  release();
  await until(runner, convId, live => live.background.length === 0, "the background tasks to end");
  assert.equal((await status()).status, "done");
  await eventually(async () => assert.equal(claude.inputsEnded[0], true));
});

test("A message sent while a background task runs goes to the same Claude Code", async () => {
  const { claude, runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-bg2", home);
    yield sessionState("running");
    if (turn.prompt === "Go")
      yield backgroundTasks("server");
    else
      yield backgroundTasks();
    yield resultMessage(false, `Answer to ${turn.prompt}`);
    yield sessionState("idle");
  });
  await until(runner, convId, ended, "the end of the first turn");
  assert.equal(claude.inputsEnded[0], false);

  await api.sendMessage({ workspaceId, convId, text: "Next" });
  assert.equal(runner.getLive(convId).running, true);
  await until(runner, convId, ended, "the end of the second turn");
  await eventually(async () => assert.equal(claude.inputsEnded[0], true));
  assert.deepEqual(claude.turns.map(t => t.prompt), ["Go", "Next"]);
  assert.equal(claude.inputsEnded.length, 1);
});

test("A message sent while Claude works is taken into the running turn", async () => {
  let checked = () => { };
  const statusChecked = new Promise<void>(resolve => checked = resolve);
  const { claude, runner, api, workspaceId, convId, status } = await setup(async function* (turn) {
    yield init("fake-session-steer1", home);
    await turn.messageArrived(); //Claude runs a tool meanwhile
    await statusChecked; //(the test looks at the status while the turn runs)
    yield* turn.takeQueued(); //and gets its result
    yield assistantText("Done, with the follow-up");
    yield resultMessage(false, "Done, with the follow-up");
  });
  await until(runner, convId, l => l.running, "the turn");
  await api.sendMessage({ workspaceId, convId, text: "Also do this" });
  assert.deepEqual(runner.getLive(convId).queued.map(q => q.text), ["Also do this"]);
  assert.equal((await status()).status, "working");
  checked();

  const live = await until(runner, convId, ended, "the end of the turn");
  assert.deepEqual(claude.turns.map(t => t.prompt), ["Go"], "one turn");
  assert.deepEqual(claude.turns[0].takenIn, ["Also do this"]);
  assert.deepEqual(live.queued, []);
  assert.equal(live.prompt, "Also do this", "shown until it is in the transcript");
  await eventually(async () => assert.equal(claude.inputsEnded[0], true));
});

test("A message Claude doesn't take into the running turn runs as the next turn", async () => {
  const prompts: string[] = [];
  const { claude, runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-steer2", home);
    if (turn.prompt === "Go")
      await turn.messageArrived(); //only writes text: there is no point to take the message in
    yield resultMessage(false, `Answer to ${turn.prompt}`);
  });
  runner.on("live", id => id === convId && prompts.at(-1) !== runner.getLive(convId).prompt && prompts.push(runner.getLive(convId).prompt));
  let turnsEnded = 0;
  runner.on("turnEnded", () => ++turnsEnded);
  await until(runner, convId, l => l.running, "the turn");
  await api.sendMessage({ workspaceId, convId, text: "Then this" });

  const live = await until(runner, convId, ended, "the end of both turns");
  assert.deepEqual(claude.turns.map(t => t.prompt), ["Go", "Then this"]);
  assert.equal(turnsEnded, 1, "the conversation kept working in between");
  assert.equal(live.prompt, "Then this");
  assert.ok(prompts.includes("Then this"));
  await eventually(async () => assert.equal(claude.inputsEnded[0], true));
  assert.equal(claude.inputsEnded.length, 1, "the same Claude Code");
});

test("Stopping drops the messages Claude didn't take in yet", async () => {
  const { claude, runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-steer3", home);
    await turn.ask("Bash", { command: "make" });
    yield resultMessage(true);
  });
  await until(runner, convId, l => l.requests.length > 0, "the request");
  await api.sendMessage({ workspaceId, convId, text: "Never mind" });
  await api.stopConversation({ workspaceId, convId });
  const live = await until(runner, convId, ended, "the end of the turn");
  assert.deepEqual(live.queued, []);
  assert.equal(live.error, "");
  await new Promise(resolve => setTimeout(resolve, 50)); //Claude Code was stopped, so it never gets to the message
  assert.deepEqual(claude.turns.map(t => t.prompt), ["Go"]);
});

test("A message Claude hasn't read yet can be cancelled, and comes back with its images", async () => {
  let release = () => {};
  const go = new Promise<void>(resolve => release = resolve);
  const image = { mimeType: "image/png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).toString("base64") };
  const { claude, runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-cancel1", home);
    if (turn.prompt === "Go") {
      await go; //Claude runs a tool meanwhile
      yield* turn.takeQueued();
    }
    yield resultMessage(false, `Answer to ${turn.prompt}`);
  });
  await until(runner, convId, l => l.running, "the turn");
  await api.sendMessage({ workspaceId, convId, text: "Oops", images: [image] });
  await api.sendMessage({ workspaceId, convId, text: "Keep this" });
  const [oops] = runner.getLive(convId).queued;
  assert.deepEqual(await api.cancelQueuedMessage({ workspaceId, convId, messageId: oops.id }), { text: "Oops", images: [image], files: [] });
  assert.deepEqual(runner.getLive(convId).queued.map(q => q.text), ["Keep this"]);
  await assert.rejects(api.cancelQueuedMessage({ workspaceId, convId, messageId: oops.id }), /already read/);

  release();
  await until(runner, convId, ended, "the end of the turn");
  assert.deepEqual(claude.turns.map(t => t.prompt), ["Go"]);
  assert.deepEqual(claude.turns[0].takenIn, ["Keep this"], "only the message that wasn't cancelled");
});

test("A message Claude has read can't be cancelled", async () => {
  let release = () => {};
  const go = new Promise<void>(resolve => release = resolve);
  const { runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-cancel2", home);
    await turn.messageArrived();
    yield* turn.takeQueued();
    await go;
    yield resultMessage(false, "Done");
  });
  await until(runner, convId, l => l.running, "the turn");
  await api.sendMessage({ workspaceId, convId, text: "Read me" });
  const [message] = runner.getLive(convId).queued;
  await until(runner, convId, l => !l.queued.length, "Claude reading it");
  await assert.rejects(api.cancelQueuedMessage({ workspaceId, convId, messageId: message.id }), /already read/);
  release();
  await until(runner, convId, ended, "the end of the turn");
});

test("Cancelling the only message a result left unanswered ends the turn", async () => {
  let release = () => {};
  const go = new Promise<void>(resolve => release = resolve);
  /** The runner has handled the result: it asks for the next message only once it's done with one */
  let resultHandled = false;
  const { claude, runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-cancel3", home);
    if (turn.prompt === "Go") {
      await turn.messageArrived(); //only writes text: the message waits for the next turn
      yield resultMessage(false, "Answer to Go");
      resultHandled = true;
      await go; //the result is in, but Claude Code hasn't started the next message yet
    } else {
      yield resultMessage(false, `Answer to ${turn.prompt}`);
    }
  });
  await until(runner, convId, l => l.running, "the turn");
  await api.sendMessage({ workspaceId, convId, text: "Never mind" });
  const [message] = runner.getLive(convId).queued;
  //Cancel only after that: the fake's script runs no further than the runner has read, so it would never see the message
  await eventually(async () => assert.ok(resultHandled)); //the result came in, leaving the message
  assert.equal(runner.getLive(convId).running, true, "waits for the message");
  assert.deepEqual(await api.cancelQueuedMessage({ workspaceId, convId, messageId: message.id }), { text: "Never mind", images: [], files: [] });
  const live = await until(runner, convId, ended, "the end of the turn");
  assert.deepEqual(live.queued, []);
  assert.equal(live.error, "");
  release();
  await eventually(async () => assert.equal(claude.inputsEnded[0], true));
  assert.deepEqual(claude.turns.map(t => t.prompt), ["Go"], "the cancelled message never ran");
});

test("Claude Code is closed when the last background task ended and it doesn't continue", async () => {
  let release = () => {};
  const taskEnded = new Promise<void>(resolve => release = resolve);
  const { claude, runner, convId } = await setup(async function* () {
    yield init("fake-session-bg3", home);
    yield backgroundTasks("sleep");
    yield resultMessage(false, "Started");
    await taskEnded;
    yield backgroundTasks();
  }, new FakeViewers, 30);
  await until(runner, convId, ended, "the end of the turn");
  release();
  await eventually(async () => assert.equal(claude.inputsEnded[0], true));
  assert.equal(runner.getLive(convId).running, false);
});

test("Removing a conversation stops a Claude Code that only runs for its background tasks", async () => {
  const { claude, runner, api, workspaceId, convId } = await setup(async function* () {
    yield init("fake-session-bg4", home);
    yield backgroundTasks("server");
    yield resultMessage(false, "Started");
  });
  await until(runner, convId, ended, "the end of the turn");
  assert.equal(claude.inputsEnded[0], false);
  const { getConversationBrowserDir } = await import("../src/server/config.ts");
  const profile = getConversationBrowserDir(workspaceId, convId);
  mkdirSync(profile, { recursive: true });
  writeFileSync(path.join(profile, "Cookies"), "logged in");
  await api.removeConversation({ workspaceId, convId });
  assert.equal(claude.turns[0].options.abortController!.signal.aborted, true);
  assert.equal(runner.getLive(convId).running, false);
  assert.equal(existsSync(profile), false, "its browser's profile, with its logins, goes with it");
});

/* Moving a conversation to another workspace (see "Moving a conversation" in doc/ui.md) */

test("A conversation moves to another workspace with its log, and its next turn gets that workspace's folders", async () => {
  const { getConversationLogPath } = await import("../src/server/config.ts");
  const extra = mkdtempSync(path.join(home, "move-"));
  const { claude, runner, api, workspaceId, convId, status } = await setup(async function* () {
    yield init("fake-session-move", home);
    yield resultMessage(false, "Done");
  });
  await until(runner, convId, ended, "the end of the first turn");
  await eventually(async () => assert.equal((await status()).canMove, true, "once Claude Code has exited"));
  const log = getConversationLogPath(workspaceId, convId);
  mkdirSync(path.dirname(log), { recursive: true });
  writeFileSync(log, "the log");
  const { getConversationBrowserDir } = await import("../src/server/config.ts");
  mkdirSync(getConversationBrowserDir(workspaceId, convId), { recursive: true });
  writeFileSync(path.join(getConversationBrowserDir(workspaceId, convId), "Cookies"), "logged in");

  const target = await api.addWorkspace({ title: "Other", folders: [{ type: "folder", value: extra }] });
  await api.moveConversation({ workspaceId, convId, targetWorkspaceId: target });
  assert.equal((await api.listConversations({ workspaceId })).some(c => c.id === convId), false);
  const moved = (await api.listConversations({ workspaceId: target })).find(c => c.id === convId);
  assert.equal(moved?.cwd, home, "it keeps its working folder");
  assert.equal(existsSync(log), false);
  assert.equal(readFileSync(getConversationLogPath(target, convId), "utf8"), "the log");
  assert.equal(readFileSync(path.join(getConversationBrowserDir(target, convId), "Cookies"), "utf8"), "logged in", "its browser keeps its logins");
  assert.equal(existsSync(getConversationBrowserDir(workspaceId, convId)), false);

  await api.sendMessage({ workspaceId: target, convId, text: "Again" });
  await until(runner, convId, ended, "the end of the turn after the move");
  assert.equal(claude.turns.at(-1)!.options.cwd, home);
  assert.equal(claude.turns.at(-1)!.options.resume, "fake-session-move");
  assert.deepEqual(claude.turns.at(-1)!.options.additionalDirectories, [extra], "the new workspace's folders");

  await api.moveConversation({ workspaceId: target, convId, targetWorkspaceId: target }); //its own workspace: nothing changes
  await assert.rejects(api.moveConversation({ workspaceId: target, convId, targetWorkspaceId: "00000000-0000-0000-0000-000000000000" }), /No such workspace/);
  await assert.rejects(api.moveConversation({ workspaceId, convId, targetWorkspaceId: target }), /No such conversation/);
});

test("A conversation can't move while Claude works on it or Claude Code runs for its background tasks", async () => {
  let release = () => {}, finish = () => {};
  const taskEnded = new Promise<void>(resolve => release = resolve);
  const turnDone = new Promise<void>(resolve => finish = resolve);
  const { runner, api, workspaceId, convId, status } = await setup(async function* () {
    yield init("fake-session-move-bg", home);
    yield streamText("Working");
    await turnDone;
    yield backgroundTasks("build");
    yield resultMessage(false, "Started");
    await taskEnded;
    yield backgroundTasks();
  }, new FakeViewers, 30);
  const target = await api.addWorkspace({ title: "Other", folders: [{ type: "folder", value: home }] });
  assert.equal((await status()).canMove, false);
  await assert.rejects(api.moveConversation({ workspaceId, convId, targetWorkspaceId: target }), /stop it first/);
  finish();
  await until(runner, convId, ended, "the end of the turn");
  assert.equal((await status()).canMove, false, "Claude Code still runs for the background task");
  await assert.rejects(api.moveConversation({ workspaceId, convId, targetWorkspaceId: target }), /stop it first/);
  release();
  await eventually(async () => assert.equal((await status()).canMove, true));
  await api.moveConversation({ workspaceId, convId, targetWorkspaceId: target });
  assert.ok((await api.listConversations({ workspaceId: target })).some(c => c.id === convId));
});

/** The settings of a Claude conversation as the API lists them */
async function settingsOf(status: () => Promise<Awaited<ReturnType<ReturnType<typeof createAPI>["listConversations"]>>[number]>) {
  const row = await status();
  return { name: row.name, permissionMode: row.permissionMode, model: row.model };
}

test("Changing the permission mode and model while Claude works switches the running Claude Code", async () => {
  let during = { permissionMode: "", model: "" };
  const { claude, runner, api, workspaceId, convId, status } = await setup(async function* (turn) {
    yield init("fake-session-settings1", home);
    await turn.ask("Bash", { command: "ls" }, "toolu_s1");
    during = { ...turn.query };
    yield resultMessage();
  });
  await until(runner, convId, l => l.requests.length > 0, "the permission request");
  await api.updateConversation({ workspaceId, convId, name: "  Renamed  ", permissionMode: "acceptEdits", model: "sonnet" });
  assert.deepEqual(claude.controls.calls, [{ setPermissionMode: "acceptEdits" }, { setModel: "sonnet" }]);
  assert.deepEqual(await settingsOf(status), { name: "Renamed", permissionMode: "acceptEdits", model: "sonnet" });
  assert.equal(runner.getLive(convId).requests.length, 1, "a waiting request stays open");

  await api.answerRequest({ workspaceId, convId, requestId: "toolu_s1", allow: true });
  await until(runner, convId, ended);
  assert.deepEqual(during, { permissionMode: "acceptEdits", model: "sonnet" });
});

test("Without a running Claude Code, changed settings apply to the next turn", async () => {
  const { claude, runner, api, workspaceId, convId, status } = await setup(async function* () {
    yield init("fake-session-settings2", home);
    yield resultMessage();
  });
  await until(runner, convId, ended);
  await eventually(async () => assert.equal(claude.inputsEnded[0], true));

  await api.updateConversation({ workspaceId, convId, permissionMode: "bypassPermissions", model: "haiku" });
  assert.deepEqual(claude.controls.calls, []);
  assert.deepEqual(await settingsOf(status), { name: "Test #1", permissionMode: "bypassPermissions", model: "haiku" });
  await api.sendMessage({ workspaceId, convId, text: "Next" });
  await until(runner, convId, ended);
  assert.equal(claude.turns[1].options.permissionMode, "bypassPermissions");
  assert.equal(claude.turns[1].options.allowDangerouslySkipPermissions, true);
  assert.equal(claude.turns[1].options.model, "haiku");

  //Back to the defaults
  await api.updateConversation({ workspaceId, convId, permissionMode: "", model: "" });
  assert.deepEqual(await settingsOf(status), { name: "Test #1", permissionMode: "", model: "" });
  await api.sendMessage({ workspaceId, convId, text: "Again" });
  await until(runner, convId, ended);
  assert.equal(claude.turns[2].options.permissionMode, undefined);
  assert.equal(claude.turns[2].options.model, undefined);
});

test("The mode Claude Code says is in effect is stored, and a refused mode changes nothing", async () => {
  const { claude, runner, api, workspaceId, convId, status } = await setup(async function* (turn) {
    yield init("fake-session-settings3", home);
    await turn.ask("Bash", { command: "ls" }, "toolu_s3");
    yield resultMessage();
  });
  await until(runner, convId, l => l.requests.length > 0, "the permission request");

  claude.controls.answerMode = () => "default";
  await api.updateConversation({ workspaceId, convId, permissionMode: "auto" });
  assert.equal((await settingsOf(status)).permissionMode, "");

  claude.controls.answerMode = () => { throw new Error("Mode not available"); };
  await assert.rejects(api.updateConversation({ workspaceId, convId, name: "Not stored", permissionMode: "plan" }), /Mode not available/);
  assert.deepEqual(await settingsOf(status), { name: "Test #1", permissionMode: "", model: "" });

  await api.stopConversation({ workspaceId, convId });
  await until(runner, convId, ended);
});

test("A running Claude Code can only switch to bypassPermissions if it started in that mode", async () => {
  let release = () => {};
  const proceed = new Promise<void>(resolve => release = resolve);
  const { claude, runner, api, workspaceId, convId, status } = await setup(async function* () {
    yield init("fake-session-settings4", home);
    await proceed;
    yield resultMessage();
  });
  await until(runner, convId, l => l.transcriptVersion > 1, "Claude Code to start");
  await assert.rejects(api.updateConversation({ workspaceId, convId, permissionMode: "bypassPermissions" }), /bypassPermissions/);
  assert.deepEqual(claude.controls.calls, []);
  assert.equal((await settingsOf(status)).permissionMode, "");

  const bypassId = await api.startConversation({ workspaceId, prompt: "Go", permissionMode: "bypassPermissions" });
  await until(runner, bypassId, l => l.transcriptVersion > 1, "Claude Code to start");
  await api.updateConversation({ workspaceId, convId: bypassId, permissionMode: "acceptEdits" });
  await api.updateConversation({ workspaceId, convId: bypassId, permissionMode: "bypassPermissions" });
  assert.deepEqual(claude.controls.calls, [{ setPermissionMode: "acceptEdits" }, { setPermissionMode: "bypassPermissions" }]);

  release();
  await until(runner, convId, ended);
  await until(runner, bypassId, ended);
});

test("Changed settings reach a Claude Code that is kept for its background tasks", async () => {
  const models: string[] = [];
  const { claude, runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-settings5", home);
    models.push(turn.query.model);
    yield backgroundTasks(...(turn.prompt === "Go" ? ["server"] : []));
    yield resultMessage();
  });
  await until(runner, convId, ended);
  await api.updateConversation({ workspaceId, convId, model: "opus" });
  assert.deepEqual(claude.controls.calls, [{ setModel: "opus" }]);
  await api.sendMessage({ workspaceId, convId, text: "Next" });
  await until(runner, convId, ended);
  assert.deepEqual(models, ["", "opus"]);
  assert.equal(claude.inputsEnded.length, 1, "the same Claude Code");
});

test("A permission mode Claude Code switches to by itself is stored", async () => {
  const { runner, convId, status } = await setup(async function* () {
    yield init("fake-session-settings6", home);
    yield statusMode("acceptEdits");
    yield resultMessage();
  });
  await until(runner, convId, ended);
  await eventually(async () => assert.equal((await settingsOf(status)).permissionMode, "acceptEdits"));
});

test("Conversation settings are validated", async () => {
  const { runner, api, workspaceId, convId } = await setup(async function* () {
    yield resultMessage();
  });
  await until(runner, convId, ended);
  await assert.rejects(api.updateConversation({ workspaceId, convId, permissionMode: "yolo" }), /Unknown permission mode/);
  await assert.rejects(api.updateConversation({ workspaceId, convId, model: "opus; rm -rf /" }), /Invalid model/);
  await assert.rejects(api.startConversation({ workspaceId, prompt: "Go", permissionMode: "yolo" }), /Unknown permission mode/);
});

/** Claude's titles per session id, as the fake getSessionInfo() returns them */
function fakeTitles() {
  const titles = new Map<string, string>();
  const sessionTitle: TitleFunction = async sessionId => titles.get(sessionId);
  return { titles, sessionTitle };
}

const oneTurn: Script = async function* () {
  yield init("fake-session-title", home);
  yield resultMessage();
};

test("A conversation's name follows Claude's title, once there is one", async () => {
  const { titles, sessionTitle } = fakeTitles();
  const { runner, api, workspaceId, convId, status } = await setup(oneTurn, new FakeViewers, undefined, sessionTitle);
  await until(runner, convId, ended);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await settingsOf(status)).name, "Test #1", "no title yet: the temporary name stays");
  const row = await status();
  assert.equal(row.nameFromClaude, true);

  titles.set("fake-session-title", "Fix   the\nlogin page");
  await api.sendMessage({ workspaceId, convId, text: "Next" });
  await until(runner, convId, ended);
  await eventually(async () => assert.equal((await settingsOf(status)).name, "Fix the login page"));

  titles.set("fake-session-title", "x".repeat(100));
  await api.sendMessage({ workspaceId, convId, text: "Again" });
  await until(runner, convId, ended);
  await eventually(async () => assert.equal((await settingsOf(status)).name, `${"x".repeat(79)}…`));
});

test("A conversation gets Claude's title while its first turn still runs", async () => {
  const { titles, sessionTitle } = fakeTitles();
  const { runner, api, workspaceId, convId, status } = await setup(async function* (turn) {
    yield init("fake-session-title", home);
    await turn.ask("AskUserQuestion", colourQuestions, "toolu_t1");
    yield resultMessage();
  }, new FakeViewers, undefined, sessionTitle);
  await until(runner, convId, l => l.requests.length > 0, "the question");
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal((await settingsOf(status)).name, "Test #1", "no title yet: the temporary name stays");

  titles.set("fake-session-title", "Favourite colours");
  await eventually(async () => assert.equal((await settingsOf(status)).name, "Favourite colours"));
  assert.equal(runner.getLive(convId).running, true, "before the turn ended");
  await api.answerRequest({ workspaceId, convId, requestId: "toolu_t1", allow: false });
  await until(runner, convId, ended);
});

test("A name you give a conversation doesn't follow Claude's title, until you clear it", async () => {
  const { titles, sessionTitle } = fakeTitles();
  titles.set("fake-session-title", "Claude's title");
  const { runner, api, workspaceId, convId, status } = await setup(oneTurn, new FakeViewers, undefined, sessionTitle, "My name");
  await until(runner, convId, ended);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await settingsOf(status)).name, "My name");

  await api.updateConversation({ workspaceId, convId, name: "" });
  assert.equal((await settingsOf(status)).name, "Claude's title", "follows right away");

  await api.updateConversation({ workspaceId, convId, name: "Mine again" });
  titles.set("fake-session-title", "Newer title");
  await api.sendMessage({ workspaceId, convId, text: "Next" });
  await until(runner, convId, ended);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await settingsOf(status)).name, "Mine again");
  const row = await status();
  assert.equal(row.nameFromClaude, false);
});

/** A new runner and API on the same state file: what the backend sees after a restart */
function restart(script: Script = async function* (turn) {
  yield init(`fake-session-${turn.prompt}`, home);
  yield resultMessage();
}) {
  const runner = new ConversationRunner({ query: fakeClaude(script).query, stopGraceMs: 50 });
  return { runner, api: createAPI({ conversations: runner }) };
}

test("Turns cut off by a restart show what they were doing, until the next turn", async () => {
  const { runner, api, workspaceId, convId: working } = await setup(async function* (turn) {
    yield init(`fake-session-cut-${turn.prompt}`, home);
    if (turn.prompt === "ask")
      await turn.ask("AskUserQuestion", colourQuestions, "toolu_cut");
    else if (turn.prompt === "fail")
      throw new Error("Claude Code crashed");
    else if (turn.prompt === "ok")
      yield resultMessage();
    await new Promise(() => { }); //still busy when the backend restarts
  });
  const asking = await api.startConversation({ workspaceId, prompt: "ask" });
  const failing = await api.startConversation({ workspaceId, prompt: "fail" });
  const fine = await api.startConversation({ workspaceId, prompt: "ok" });
  await until(runner, working, l => l.running);
  await until(runner, asking, l => l.requests.length > 0);
  await until(runner, failing, l => Boolean(l.error));
  await until(runner, fine, ended);
  const statusOf = async (backend: { api: typeof api }, convId: string) => (await backend.api.listConversations({ workspaceId })).find(c => c.id === convId)!;
  //The statuses are stored as they change, not only at a restart
  await eventually(async () => {
    const restarted = restart();
    assert.equal((await statusOf(restarted, working)).statusLabel, "Resume - Working");
    assert.equal((await statusOf(restarted, asking)).statusLabel, "Resume - Needed input");
    assert.equal((await statusOf(restarted, failing)).statusLabel, "Resume - Error");
  });
  assert.equal((await statusOf({ api }, working)).status, "working", "the backend that runs the turn knows better");
  assert.equal((await statusOf({ api }, failing)).status, "error");

  const restarted = restart();
  for (const convId of [working, asking, failing]) {
    assert.equal((await statusOf(restarted, convId)).status, "resume");
    assert.equal((await statusOf(restarted, convId)).canDismiss, true);
  }
  assert.equal((await statusOf(restarted, fine)).status, "done");
  const workspace = (await restarted.api.listWorkspaces()).find(t => t.id === workspaceId)!;
  assert.equal(workspace.status, "resume");
  assert.equal(workspace.statusLabel, "Resume");

  //The question whether to resume them is about the turns that were cut off, not the one that had failed
  const names = async (backend: { api: typeof api }) => (await backend.api.getCutOffTurns()).map(t => t.convId).sort();
  assert.deepEqual(await names(restarted), [working, asking].sort());
  assert.deepEqual(await names({ api }), [], "the backend that runs the turns has nothing to resume");
  //Ignore: they stay as they are, and aren't asked about again, also not after another restart
  await restarted.api.answerCutOffTurns({ resume: false });
  assert.deepEqual(await names(restarted), []);
  assert.deepEqual(await names(restart()), []);
  assert.equal((await statusOf(restarted, asking)).statusLabel, "Resume - Needed input");

  //Resuming it (sending a message) runs a turn as usual
  await restarted.api.sendMessage({ workspaceId, convId: working, text: "go on" });
  await until(restarted.runner, working, ended);
  await eventually(async () => assert.equal((await statusOf(restart(), working)).status, "done"));
});

test("The turns cut off by a restart can be resumed in one go", async () => {
  const { runner, api, workspaceId, convId: first } = await setup(async function* (turn) {
    yield init(`fake-session-resume-${turn.prompt}`, home);
    await new Promise(() => { }); //still busy when the backend restarts
  });
  const second = await api.startConversation({ workspaceId, prompt: "Go too" });
  await until(runner, first, l => l.running);
  await until(runner, second, l => l.running);
  await eventually(async () => assert.equal((await restart().api.getCutOffTurns()).filter(t => t.workspaceId === workspaceId).length, 2));

  const prompts: string[] = [];
  let hang = false;
  const restarted = restart(async function* (turn) {
    prompts.push(turn.prompt);
    yield init(`fake-session-resumed-${prompts.length}`, home);
    if (hang)
      await new Promise(() => { });
    yield resultMessage();
  });
  const mine = async (backend = restarted) => (await backend.api.getCutOffTurns()).filter(t => t.workspaceId === workspaceId).map(t => t.convId).sort();
  assert.deepEqual((await restarted.api.getCutOffTurns()).find(t => t.convId === first), { workspaceId, convId: first, name: "Test #1", workspaceTitle: "Test" });
  //Ignored, then resumed by hand and cut off again: that is asked about again
  await restarted.api.answerCutOffTurns({ resume: false });
  assert.deepEqual(await mine(), []);
  hang = true;
  await restarted.api.sendMessage({ workspaceId, convId: first, text: "go on" });
  await until(restarted.runner, first, l => l.running);
  await eventually(async () => assert.deepEqual(await mine(restart()), [first]));
  hang = false;

  const again = restart(async function* (turn) {
    prompts.push(turn.prompt);
    yield init(`fake-session-resumed-${prompts.length}`, home);
    yield resultMessage();
  });
  prompts.length = 0;
  await again.api.answerCutOffTurns({ resume: true });
  await until(again.runner, first, ended);
  assert.deepEqual(prompts, [resumeCutOffPrompt], "only the one that is asked about is resumed");
  assert.deepEqual(await mine(again), []);
  await eventually(async () => assert.equal((await again.api.listConversations({ workspaceId })).find(c => c.id === first)!.status, "done"));
  assert.equal((await again.api.listConversations({ workspaceId })).find(c => c.id === second)!.status, "resume", "the ignored one stays as it is");
});

test("Dismissing a question, a turn to resume or open requests makes the conversation Dismissed", async () => {
  const runner = new ConversationRunner({
    query: fakeClaude(async function* (turn) {
      yield init(`fake-session-dismiss-${turn.prompt}`, home);
      if (turn.prompt === "ask")
        await turn.ask("AskUserQuestion", colourQuestions, "toolu_dismiss");
      else if (turn.prompt === "hang")
        await new Promise(() => { });
      yield resultMessage(false, turn.prompt === "question" ? "Which file?" : "Done");
    }).query,
    classify: async text => text === "Which file?" ? { kind: "question", summary: "Which file" } : { kind: "done", summary: "" },
    stopGraceMs: 50
  });
  const api = createAPI({ conversations: runner });
  const workspaceId = await api.addWorkspace({ title: "Dismiss", folders: [{ type: "folder", value: home }] });
  const statusOf = async (convId: string, backend = api) => (await backend.listConversations({ workspaceId })).find(c => c.id === convId)!;
  const workspaceStatus = async (backend = api) => (await backend.listWorkspaces()).find(t => t.id === workspaceId)!.status;

  const done = await api.startConversation({ workspaceId, prompt: "done" });
  await until(runner, done, ended);
  assert.equal((await statusOf(done)).canDismiss, false);
  await assert.rejects(api.dismissConversation({ workspaceId, convId: done }), /doesn't wait for you/);

  const question = await api.startConversation({ workspaceId, prompt: "question" });
  await eventually(async () => assert.equal((await statusOf(question)).status, "question"));
  assert.equal((await statusOf(question)).canDismiss, true);
  await api.dismissConversation({ workspaceId, convId: question });
  assert.equal((await statusOf(question)).status, "dismissed");
  assert.equal((await statusOf(question)).statusLabel, "Dismissed");

  const asking = await api.startConversation({ workspaceId, prompt: "ask" });
  await until(runner, asking, l => l.requests.length > 0);
  assert.equal((await statusOf(asking)).canDismiss, true);
  await api.dismissConversation({ workspaceId, convId: asking });
  await until(runner, asking, ended, "the stopped turn");
  assert.equal((await statusOf(asking)).status, "dismissed");

  const hanging = await api.startConversation({ workspaceId, prompt: "hang" });
  await until(runner, hanging, l => l.running);
  assert.equal((await statusOf(hanging)).canDismiss, false, "a working conversation can't be dismissed");
  await assert.rejects(api.dismissConversation({ workspaceId, convId: hanging }), /doesn't wait for you/);
  await eventually(async () => assert.equal((await statusOf(hanging, restart().api)).status, "resume"));
  const restarted = restart();
  assert.equal(await workspaceStatus(restarted.api), "resume");
  await restarted.api.dismissConversation({ workspaceId, convId: hanging });
  assert.equal((await statusOf(hanging, restarted.api)).status, "dismissed");
  //Dismissed counts as done for the workspace (nothing is unread here: this runner doesn't track it)
  assert.equal(await workspaceStatus(restarted.api), "done");

  //The next turn clears it
  await restarted.api.sendMessage({ workspaceId, convId: question, text: "again" });
  await until(restarted.runner, question, ended);
  await eventually(async () => assert.equal((await statusOf(question, restarted.api)).status, "done"));
});

test("Images sent along with a message reach Claude as image blocks before the text", async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).toString("base64");
  const gif = Buffer.from("GIF89a....").toString("base64");
  const imageBlock = (media_type: string, data: string) => ({ type: "image", source: { type: "base64", media_type, data } });
  const { claude, runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-images", home);
    if (turn.prompt === "Go")
      await turn.messageArrived(); //Claude runs a tool meanwhile
    yield* turn.takeQueued(); //and gets its result
    yield resultMessage(false, "Seen");
  });
  await until(runner, convId, l => l.running, "the turn");
  //Sent while the turn runs: queued with its images, which the live state only counts
  await api.sendMessage({ workspaceId, convId, text: "Like this", images: [{ mimeType: "image/png", data: png }] });
  assert.deepEqual(runner.getLive(convId).queued.map(({ text, images }) => ({ text, images })), [{ text: "Like this", images: 1 }]);
  await until(runner, convId, ended, "the end of the first turn");
  assert.equal(claude.turns[0].content, "Go", "without images the content stays text");
  assert.deepEqual(claude.turns[0].takenInContent, [[imageBlock("image/png", png), { type: "text", text: "Like this" }]]);

  //Only images, no text
  await api.sendMessage({ workspaceId, convId, text: " ", images: [{ mimeType: "image/png", data: gif }] });
  await until(runner, convId, ended, "the end of the second turn");
  assert.deepEqual(claude.turns[1].content, [imageBlock("image/gif", gif)], "the type comes from the bytes");

  await assert.rejects(api.sendMessage({ workspaceId, convId, text: "x", images: [{ mimeType: "image/png", data: Buffer.from("<svg/>").toString("base64") }] }), /Not a PNG/);
  await assert.rejects(api.startConversation({ workspaceId, prompt: " " }), /needs a prompt/);
  const imageOnly = await api.startConversation({ workspaceId, prompt: "", images: [{ mimeType: "image/png", data: png }] });
  await until(runner, imageOnly, ended, "the image-only conversation");
  assert.deepEqual(claude.turns.at(-1)!.content, [imageBlock("image/png", png)]);
});

test("Files sent along with a message are stored with the conversation, and Claude gets their paths", async () => {
  const data = (text: string) => Buffer.from(text).toString("base64");
  const handedOver = (...paths: string[]) => `Files handed over with this message (copies that Hooivork keeps with this conversation):\n${paths.map(file => `- ${file}`).join("\n")}`;
  let read: PermissionResult | undefined;
  const { claude, runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-files", home);
    if (turn.prompt === "Go")
      await turn.messageArrived(); //Claude runs a tool meanwhile
    yield* turn.takeQueued(); //and gets its result
    const sent = /^- (.*)$/m.exec(turn.takenIn[0] ?? "");
    if (sent)
      read = await turn.ask("Read", { file_path: sent[1] });
    yield resultMessage(false, "Seen");
  });
  const dir = getConversationFilesDir(workspaceId, convId);
  await until(runner, convId, l => l.running, "the turn");

  //Sent while the turn runs: queued as typed, with the number of files. Only the last part of a name is used
  await api.sendMessage({ workspaceId, convId, text: "Read these", files: [{ name: "notes.txt", data: data("one") }, { name: "../../evil/Notes.txt", data: data("two") }, { name: "", data: "" }] });
  assert.deepEqual(runner.getLive(convId).queued.map(({ text, images, files }) => ({ text, images, files })), [{ text: "Read these", images: 0, files: 3 }]);
  await until(runner, convId, ended, "the end of the first turn");
  assert.ok(!claude.turns[0].options.additionalDirectories?.includes(dir), "no folder with files yet");
  const stored = ["notes.txt", "Notes (2).txt", "file"].map(name => path.join(dir, name));
  assert.deepEqual(claude.turns[0].takenInContent, [`Read these\n\n${handedOver(...stored)}`]);
  assert.deepEqual(stored.map(file => readFileSync(file, "utf8")), ["one", "two", ""]);
  assert.equal(read?.behavior, "allow", "Claude may read them without asking, also when it started before the folder was there");

  //Only files, no text. The folder with the files is now one of the additional directories
  await api.sendMessage({ workspaceId, convId, text: " ", files: [{ name: "notes.txt", data: data("three") }] });
  await until(runner, convId, ended, "the end of the second turn");
  assert.equal(claude.turns[1].content, handedOver(path.join(dir, "notes (3).txt")), "a file never replaces another");

  await assert.rejects(api.sendMessage({ workspaceId, convId, text: "x", files: [{ name: "a", data: "not base64!" }] }), /Invalid file data/);
  await assert.rejects(api.sendMessage({ workspaceId, convId, text: "x", files: [{ name: "big.bin", data: Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64") }] }), /big\.bin is larger than 10 MB/);
  await assert.rejects(api.sendMessage({ workspaceId, convId, text: "x", files: Array.from({ length: 21 }, () => ({ name: "a", data: "" })) }), /At most 20 files/);

  //A new conversation with only a file
  const fileOnly = await api.startConversation({ workspaceId, prompt: "", files: [{ name: "spec.pdf", data: data("%PDF") }] });
  await until(runner, fileOnly, ended, "the file-only conversation");
  const spec = path.join(getConversationFilesDir(workspaceId, fileOnly), "spec.pdf");
  assert.equal(claude.turns.at(-1)!.content, handedOver(spec));
  assert.ok(claude.turns.at(-1)!.options.additionalDirectories?.includes(path.dirname(spec)));
  assert.equal(readFileSync(spec, "utf8"), "%PDF");
});

test("A cancelled message comes back with its files, and their stored copies are deleted", async () => {
  let release = () => {};
  const go = new Promise<void>(resolve => release = resolve);
  const { runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-cancelfiles", home);
    if (turn.prompt === "Go") {
      await go;
      yield* turn.takeQueued();
    }
    yield resultMessage(false, "Done");
  });
  const dir = getConversationFilesDir(workspaceId, convId);
  await until(runner, convId, l => l.running, "the turn");
  const file = { name: "notes.txt", data: Buffer.from("one").toString("base64") };
  await api.sendMessage({ workspaceId, convId, text: "Oops", files: [file] });
  assert.ok(existsSync(path.join(dir, "notes.txt")));
  const [oops] = runner.getLive(convId).queued;
  assert.deepEqual(await api.cancelQueuedMessage({ workspaceId, convId, messageId: oops.id }), { text: "Oops", images: [], files: [file] });
  assert.ok(!existsSync(dir), "the folder goes with its last file");
  release();
  await until(runner, convId, ended, "the end of the turn");
});

test("Only a Done or Dismissed conversation can be archived; then it is read-only and doesn't count for the workspace", async () => {
  const viewers = new FakeViewers;
  const runner = new ConversationRunner({
    query: fakeClaude(async function* (turn) {
      yield init(`fake-session-archive-${turn.prompt}`, home);
      if (turn.prompt === "hang")
        await new Promise(() => { });
      yield resultMessage(false, turn.prompt === "question" ? "Which file?" : "Done");
    }).query,
    classify: async text => text === "Which file?" ? { kind: "question", summary: "Which file" } : { kind: "done", summary: "" },
    stopGraceMs: 50
  });
  trackUnread([runner], viewers);
  const api = createAPI({ conversations: runner });
  const workspaceId = await api.addWorkspace({ title: "Archive", folders: [{ type: "folder", value: home }] });
  const statusOf = async (convId: string) => (await api.listConversations({ workspaceId })).find(c => c.id === convId)!;
  const workspaceStatus = async () => (await api.listWorkspaces()).find(t => t.id === workspaceId)!.status;

  const question = await api.startConversation({ workspaceId, prompt: "question" });
  await eventually(async () => assert.equal((await statusOf(question)).status, "question"));
  assert.equal((await statusOf(question)).canArchive, false);
  await assert.rejects(api.archiveConversation({ workspaceId, convId: question }), /Only a conversation that is Done or Dismissed/);
  await api.dismissConversation({ workspaceId, convId: question });
  assert.equal((await statusOf(question)).canArchive, true, "a dismissed one can be archived");

  const hanging = await api.startConversation({ workspaceId, prompt: "hang" });
  await until(runner, hanging, l => l.running);
  assert.equal((await statusOf(hanging)).canArchive, false);
  await assert.rejects(api.archiveConversation({ workspaceId, convId: hanging }), /Done or Dismissed/);

  const done = await api.startConversation({ workspaceId, prompt: "done" });
  await until(runner, done, ended);
  await eventually(async () => assert.equal((await statusOf(done)).unread, true));
  assert.equal((await statusOf(done)).canArchive, true);
  await api.archiveConversation({ workspaceId, convId: done });
  const archived = await statusOf(done);
  assert.equal(archived.status, "archived");
  assert.equal(archived.statusLabel, "Archived");
  assert.notEqual(archived.archived, "");
  assert.equal(archived.unread, false, "archiving marks it read");
  assert.equal(archived.canSend, false);
  assert.equal(archived.canArchive, false);
  assert.equal(archived.canDismiss, false);

  //Read-only
  await assert.rejects(api.sendMessage({ workspaceId, convId: done, text: "more" }), /archived: unarchive it first/);
  await assert.rejects(api.updateConversation({ workspaceId, convId: done, name: "New name" }), /archived/);
  await assert.rejects(api.stopConversation({ workspaceId, convId: done }), /archived/);

  //Archived ones don't count for the workspace's status
  await api.stopConversation({ workspaceId, convId: hanging });
  await until(runner, hanging, ended);
  await api.archiveConversation({ workspaceId, convId: hanging });
  viewers.look(question);
  await api.archiveConversation({ workspaceId, convId: question });
  assert.equal(await workspaceStatus(), "", "only archived conversations: no status");

  await api.unarchiveConversation({ workspaceId, convId: done });
  assert.equal((await statusOf(done)).status, "done");
  assert.equal((await statusOf(done)).archived, "");
  await api.unarchiveConversation({ workspaceId, convId: question });
  assert.equal((await statusOf(question)).status, "dismissed", "it is Dismissed again");
  assert.equal(await workspaceStatus(), "done");
  await api.sendMessage({ workspaceId, convId: done, text: "more" });
  await until(runner, done, ended);
});

test("Claude's archive_conversation archives its own conversation after the turn, if it ends well", async () => {
  /** The conversation of each prompt (the prompts differ), for the script to archive */
  const convIds = new Map<string, string>();
  const convIdOf = async (prompt: string) => {
    while (!convIds.has(prompt))
      await new Promise(resolve => setTimeout(resolve, 1));
    return convIds.get(prompt)!;
  };
  const refusals = new Map<string, string>();
  let runner: InstanceType<typeof ConversationRunner>;
  runner = new ConversationRunner({
    query: fakeClaude(async function* (turn) {
      yield init(`fake-session-selfarchive-${turn.prompt}`, home);
      const convId = await convIdOf(turn.prompt);
      if (turn.prompt === "background")
        yield backgroundTasks("server");
      if (turn.prompt === "open request") {
        void turn.ask("AskUserQuestion", colourQuestions, "toolu_archive_q");
        while (!runner.getLive(convId).requests.length)
          await new Promise(resolve => setTimeout(resolve, 1));
      }
      refusals.set(turn.prompt, runner.requestArchive(convId));
      if (turn.prompt === "open request")
        await new Promise(() => { }); //stopped by the test
      if (turn.prompt === "fail")
        yield resultMessage(true, "API error");
      else
        yield resultMessage(false, turn.prompt === "question" ? "Archive it, or keep it?" : "Archiving it.");
    }).query,
    classify: async text => text.endsWith("?") ? { kind: "question", summary: "Archive or keep" } : { kind: "done", summary: "" },
    stopGraceMs: 50
  });
  const notified: string[] = [];
  runner.on("attention", (_workspaceId: string, convId: string) => notified.push(convId));
  const api = createAPI({ conversations: runner });
  const workspaceId = await api.addWorkspace({ title: "Self-archive", folders: [{ type: "folder", value: home }] });
  const statusOf = async (convId: string) => (await api.listConversations({ workspaceId })).find(c => c.id === convId)!;
  const start = async (prompt: string) => {
    const convId = await api.startConversation({ workspaceId, prompt });
    convIds.set(prompt, convId);
    return convId;
  };

  const fine = await start("archive");
  await until(runner, fine, ended);
  assert.equal(refusals.get("archive"), "");
  await eventually(async () => assert.equal((await statusOf(fine)).status, "archived"));
  assert.ok(!notified.includes(fine), "no notification: you asked for it");

  const failing = await start("fail");
  await until(runner, failing, ended);
  assert.equal(refusals.get("fail"), "", "the tool can't know yet");
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal((await statusOf(failing)).status, "error", "a failed turn isn't archived");

  const asking = await start("question");
  await eventually(async () => assert.equal((await statusOf(asking)).status, "question"));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal((await statusOf(asking)).status, "question", "a turn that ends with a question isn't archived");

  const background = await start("background");
  await until(runner, background, ended);
  assert.match(refusals.get("background")!, /background tasks are still running \(server\)/);
  assert.equal((await statusOf(background)).status, "background");
  await api.stopConversation({ workspaceId, convId: background });

  const open = await start("open request");
  await eventually(async () => assert.ok(refusals.has("open request")));
  assert.match(refusals.get("open request")!, /question or permission request is still waiting/);
  await api.stopConversation({ workspaceId, convId: open });
  await until(runner, open, ended);
  assert.notEqual((await statusOf(open)).status, "archived");

  //The tool tells Claude what happens, or why it refused
  const { archiveTool, allowedTools, toolInstructions } = await import("../src/server/tools.ts");
  const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map(block => block.text ?? "").join("");
  const noParams = { conversation_id: undefined, unarchive: undefined };
  const accepted = await archiveTool(workspaceId, fine, () => "").handler(noParams, undefined);
  assert.equal(accepted.isError, undefined);
  assert.match(text(accepted), /will be archived when this turn ends/);
  const refused = await archiveTool(workspaceId, fine, () => "Not archived: because.").handler(noParams, undefined);
  assert.equal(refused.isError, true);
  assert.equal(text(refused), "Not archived: because.");
  assert.ok(allowedTools.has("mcp__hooivork__archive_conversation"));
  assert.match(toolInstructions, /explicitly asks you to archive/);
});

test("The context window Claude Code reports is stored for the context meter", async () => {
  const { runner, convId } = await setup(async function* () {
    yield init("fake-session-context", home);
    yield { ...resultMessage(), modelUsage: { "claude-haiku": { contextWindow: 200_000 }, "claude-opus": { contextWindow: 1_000_000 } } } as unknown as SDKMessage;
  });
  await until(runner, convId, ended);
  const { readState, findConversation } = await import("../src/server/state.ts");
  await eventually(async () => assert.equal(findConversation(await readState(), convId)?.contextWindow, 1_000_000));
});

test("Claude can ask the user to restart the backend, who sees what a restart would interrupt", async () => {
  const { runner, api, workspaceId, convId } = await setup(async function* (turn) {
    yield init("fake-session-restart", home);
    await turn.ask("AskUserQuestion", colourQuestions, "toolu_restart_q");
    yield resultMessage();
  }, new FakeViewers, undefined, undefined, "Restart me");
  const { restartTool } = await import("../src/server/tools.ts");
  const restart = await import("../src/server/restart.ts");
  const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map(block => block.text ?? "").join("");

  //A running turn (also one that waits for an answer) would be interrupted
  const live = await until(runner, convId, l => l.requests.length > 0, "the question");
  assert.deepEqual(await api.getRestartImpact(), { conversations: [{ workspaceId, convId, name: "Restart me", workspaceTitle: "Test" }] });

  //Not started by the launcher: the tool refuses, and there is no request
  const refused = await restartTool(workspaceId, convId).handler({ reason: "New tool" }, undefined);
  assert.equal(refused.isError, true);
  assert.match(text(refused), /can't restart itself/);
  assert.equal(await api.getRestartRequest(), null);
  assert.equal((await api.getAbout()).canRestart, false);
  await assert.rejects(api.restartBackend(), /wasn't started by its launcher/);

  //Under the launcher (its IPC channel faked): the request reaches the browsers, and Cancel answers it
  const sent: unknown[] = [];
  let stopped = 0;
  const saved = { send: process.send, connected: Object.getOwnPropertyDescriptor(process, "connected") };
  process.send = ((msg: unknown, _handle: unknown, _options: unknown, callback: (e: Error | null) => void) => {
    sent.push(msg);
    callback(null);
    return true;
  }) as typeof process.send;
  Object.defineProperty(process, "connected", { value: true, configurable: true });
  restart.setStopBackend(() => stopped++);
  try {
    const pushed: unknown[] = [];
    restart.restartEvents.on("request", request => pushed.push(request));
    //The tool call waits for the answer
    let answered = false;
    const cancelled = restartTool(workspaceId, convId).handler({ reason: "  The new tool needs a restart  " }, undefined).finally(() => answered = true);
    await eventually(async () => assert.ok(await api.getRestartRequest()));
    const request = (await api.getRestartRequest())!;
    assert.deepEqual({ ...request, id: "", requested: "" }, { id: "", requested: "", reason: "The new tool needs a restart", workspaceId, convId, conversation: "Restart me", workspaceTitle: "Test" });
    await api.dismissRestartRequest({ id: "some other request" });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(await api.getRestartRequest(), "only the request itself can be cancelled");
    assert.equal(answered, false);
    //Cancel: Claude is told
    await api.dismissRestartRequest({ id: request.id });
    assert.equal(await api.getRestartRequest(), null);
    assert.equal((await cancelled).isError, undefined);
    assert.match(text(await cancelled), /The user cancelled the restart/);
    assert.deepEqual(pushed, [request, null]);

    //A newer request replaces an older one, which is told so
    const older = restartTool(workspaceId, convId).handler({ reason: "First" }, undefined);
    await eventually(async () => assert.equal((await api.getRestartRequest())?.reason, "First"));
    const aborted = new AbortController();
    const newer = restartTool(workspaceId, convId).handler({ reason: "Second" }, { signal: aborted.signal });
    assert.match(text(await older), /Another conversation asked for a restart/);
    await eventually(async () => assert.equal((await api.getRestartRequest())?.reason, "Second"));
    //A tool call that is stopped stops waiting, but the dialog stays for the user to answer
    aborted.abort();
    assert.match(text(await newer), /withdrawn/);
    assert.equal((await api.getRestartRequest())?.reason, "Second");

    //Restart now: the launcher is asked, then the backend stops
    assert.equal((await api.getAbout()).canRestart, true);
    await api.restartBackend();
    assert.deepEqual(sent, [{ type: "restart" }]);
    await eventually(async () => assert.equal(stopped, 1));
  } finally {
    process.send = saved.send;
    if (saved.connected)
      Object.defineProperty(process, "connected", saved.connected);
    else
      delete (process as { connected?: boolean }).connected;
    restart.setStopBackend(null);
  }

  //Once the turn ended, nothing would be interrupted
  await api.stopConversation({ workspaceId, convId });
  await until(runner, convId, ended);
  assert.deepEqual(await api.getRestartImpact(), { conversations: [] });
});

test("report_open_question gives the turn Claude's own question, without the classifier", async () => {
  const classified: string[] = [];
  const refusals: Record<string, string> = {};
  let runner!: InstanceType<typeof ConversationRunner>;
  const toolUse = (id: string, question: string): SDKMessage =>
    ({ type: "assistant", parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "tool_use", id, name: "mcp__hooivork__report_open_question", input: { question } }] } }) as unknown as SDKMessage;
  const toolResult = (id: string): SDKMessage =>
    ({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "Recorded." }] } }) as unknown as SDKMessage;
  const convOf = new Map<string, string>();
  runner = new ConversationRunner({
    query: fakeClaude(async function* (turn) {
      yield init(`fake-session-report-${turn.prompt}`, home);
      const convId = convOf.get(turn.prompt)!;
      if (turn.prompt === "reply first") {
        //Claude wrote its reply, calls the tool and ends its turn without more text: the result has none
        yield assistantText("I found two config files. Which one is used on staging?");
        yield toolUse("toolu_r1", "Which config file is used on staging?");
        refusals[turn.prompt] = runner.reportOpenQuestion(convId, "Which config file   is used on staging?");
        yield toolResult("toolu_r1");
        yield resultMessage(false, "");
      } else if (turn.prompt === "reply after") {
        yield toolUse("toolu_r2", "Which option?");
        refusals[turn.prompt] = runner.reportOpenQuestion(convId, "Which option?");
        yield toolResult("toolu_r2");
        yield assistantText("Option 1 is a template, option 2 a log. Which do you prefer?");
        yield resultMessage(false, "Option 1 is a template, option 2 a log. Which do you prefer?");
      } else {
        yield assistantText("All done.");
        yield resultMessage(false, "All done.");
      }
    }).query,
    classify: async text => { classified.push(text); return { kind: "done", summary: "" }; },
    stopGraceMs: 50
  });
  const notified: string[] = [];
  runner.on("attention", (_workspaceId: string, _convId: string, attention: { text: string }) => notified.push(attention.text));
  const api = createAPI({ conversations: runner });
  const workspaceId = await api.addWorkspace({ title: "Report", folders: [{ type: "folder", value: home }] });
  const statusOf = async (convId: string) => (await api.listConversations({ workspaceId })).find(c => c.id === convId)!;
  /** A conversation whose second turn gets `prompt` (the script needs the conversation's id) */
  const start = async (prompt: string) => {
    const convId = await api.startConversation({ workspaceId, prompt: "done" });
    await until(runner, convId, ended);
    convOf.set(prompt, convId);
    await api.sendMessage({ workspaceId, convId, text: prompt });
    await until(runner, convId, ended);
    return convId;
  };

  const replied = await start("reply first");
  assert.equal(refusals["reply first"], "");
  await eventually(async () => assert.equal((await statusOf(replied)).status, "question"));
  assert.equal((await statusOf(replied)).question, "Which config file is used on staging?");
  assert.ok(notified.includes("Has a question: Which config file is used on staging?"));
  assert.ok(!classified.includes("I found two config files. Which one is used on staging?"), "a reported turn isn't classified");

  const after = await start("reply after");
  assert.equal(refusals["reply after"], "");
  await eventually(async () => assert.equal((await statusOf(after)).question, "Which option?"));
  assert.ok(!classified.includes("Option 1 is a template, option 2 a log. Which do you prefer?"));

  //Turns without the tool still go to the classifier
  assert.ok(classified.includes("All done."));

  //Outside a turn, or without a question, the tool refuses
  assert.match(runner.reportOpenQuestion(replied, "Too late?"), /No turn/);
});

test("report_open_question's result is an error when the runner refuses, and never ends the turn", async () => {
  const handler = (refusal: string) => openQuestionTool(() => refusal).handler({ question: "Which?" }, {});
  const ok = await handler("");
  assert.equal(ok.isError, undefined);
  assert.equal(ok._meta, undefined, "no claude/endTurn: Claude ends its turn with its reply");
  assert.deepEqual(await handler("No turn of this conversation is running."), { content: [{ type: "text", text: "No turn of this conversation is running." }], isError: true });
});

test("While a subagent works, the activity says what it uses, and its tool results don't change that", async () => {
  //step() lets the script go on past its next next(), also when it gets there only later
  let released = 0;
  let waiting = () => { };
  const step = () => { released++; waiting(); };
  const next = () => new Promise<void>(resolve => {
    waiting = () => {
      if (released > 0) {
        released--;
        waiting = () => { };
        resolve();
      }
    };
    waiting();
  });
  const { runner, convId } = await setup(async function* () {
    yield init("fake-session-agent", home);
    yield taskProgress("Find the code", "Grep");
    await next();
    yield toolResult("toolu_sub1", "toolu_agent");
    await next();
    yield toolResult("toolu_agent");
    await next();
    yield resultMessage();
  });

  let live = await until(runner, convId, l => l.activity.startsWith("Agent"), "the subagent's activity");
  assert.equal(live.activity, "Agent “Find the code”: using Grep…");
  let version = live.transcriptVersion;
  step();
  live = await until(runner, convId, l => l.transcriptVersion > version, "the subagent's result in the transcript");
  assert.equal(live.activity, "Agent “Find the code”: using Grep…", "a subagent's tool result isn't Claude thinking");
  version = live.transcriptVersion;
  step();
  live = await until(runner, convId, l => l.transcriptVersion > version, "the Agent call's result");
  assert.equal(live.activity, "Thinking…");
  step();
  await until(runner, convId, ended, "the end of the turn");
});
