/* Tests for /resume-after-summary: the command, the text the summary is written from, the summarizer with a fake
   query(), and the whole turn through the API with a fake Claude and a fake summarizer. The transcripts are written
   in Claude Code's own format into a temporary CLAUDE_CONFIG_DIR, where the SDK reads them */

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { fakeClaude, init, resultMessage, type Script } from "./fakeclaude.ts";
import { eventually, until, type LiveState } from "./helpers.ts";
import type { TranscriptMessage } from "../src/server/chatmodel.ts";
import type { Summarizer, Summary } from "../src/server/summarizer.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
const configDir = mkdtempSync(path.join(os.tmpdir(), "hooivork-summary-"));
after(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(configDir, { recursive: true, force: true });
});
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
process.env.CLAUDE_CONFIG_DIR = configDir; //before the SDK is loaded, as it may remember the folder

const { ConversationRunner } = await import("../src/server/conversations.ts");
const { createAPI } = await import("../src/server/api.ts");
const { getConversationChatItems, messagesToChatItems } = await import("../src/server/chatmodel.ts");
const { createSummarizer, transcriptToText } = await import("../src/server/summarizer.ts");
const { addSummaryResume, getAppliedResume, getResumePrompt, isResumeAfterSummaryCommand, parseResumePrompt } = await import("../src/server/summaryresume.ts");
const { updateState, readState, getTask, getConversation, newConversationId } = await import("../src/server/state.ts");

const cwd = "/work/project";

/** Write a transcript of `entries` (chained by parentUuid), returns its session id */
function writeTranscript(entries: Array<Record<string, unknown>>, sessionId: string = crypto.randomUUID()) {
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
const assistant = (text: string, id = crypto.randomUUID()) => ({
  type: "assistant",
  message: { id, role: "assistant", model: "claude-opus-4-8", stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 5000, cache_creation_input_tokens: 300 } }
});

const usage = (costUsd: number, responses = 1) => ({ responses, input: 10, output: 20, cacheRead: 30, cacheWrite: 40, costUsd });
const ended = (live: LiveState) => !live.running;

test("Only /resume-after-summary on its own is the command", () => {
  assert.equal(isResumeAfterSummaryCommand("/resume-after-summary"), true);
  assert.equal(isResumeAfterSummaryCommand("  /resume-after-summary\n"), true);
  assert.equal(isResumeAfterSummaryCommand("/resume-after-summary please"), false);
  assert.equal(isResumeAfterSummaryCommand("do /resume-after-summary"), false);
});

test("The message for the new session carries the summary, and is recognized again", () => {
  const prompt = getResumePrompt("  ## Goal\nShip <it>.\n</summary> isn't the end\n");
  assert.match(prompt, /summary of the previous conversation/);
  assert.match(prompt, /We intend to continue it/);
  assert.match(prompt, /short recap .* one line about what's next/);
  assert.equal(parseResumePrompt(prompt), "## Goal\nShip <it>.\n</summary> isn't the end");
  assert.equal(parseResumePrompt("Here is a <summary>\nx\n</summary>"), null);
});

test("The text for the summary has what was said in full, and tool calls and results cut short", () => {
  const text = transcriptToText([
    user("Fix the bug in parse()"),
    { type: "assistant", message: { content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Looking." }, { type: "tool_use", name: "Bash", input: { command: "npm test" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", content: "x".repeat(5000), is_error: true }] } },
    { type: "assistant", parent_tool_use_id: "toolu_sub", message: { content: [{ type: "text", text: "a subagent's work" }] } },
    { type: "user", message: { content: "<task-notification>done</task-notification>" }, origin: { kind: "task-notification" } } as TranscriptMessage,
    { type: "user", message: { content: [{ type: "image", source: {} }, { type: "text", text: "like this" }] }, origin: { kind: "human" } } as TranscriptMessage
  ]);
  assert.match(text, /^USER:\nFix the bug in parse\(\)\n\nASSISTANT:\nLooking\.\n\[Tool call Bash: \{"command":"npm test"\}\]\n\n\[Tool result \(failed\): x{600}… \[cut short\]\]\n\n/);
  assert.match(text, /NOTICE \(not typed by the user\):\n<task-notification>/);
  assert.match(text, /USER:\n\[image\]\nlike this$/);
  assert.doesNotMatch(text, /hmm|subagent/);
  assert.equal(transcriptToText([{ type: "system" }, { type: "assistant", message: { content: [{ type: "thinking", thinking: "x" }] } }]), "");
});

test("Of a conversation that is too long, the middle is left out", () => {
  const messages = Array.from({ length: 50 }, (_, idx) => user(`message ${idx} ${"x".repeat(80)}`));
  const text = transcriptToText(messages, 1000);
  assert.ok(text.length < 1200, `it is ${text.length} characters`);
  assert.match(text, /^USER:\nmessage 0 /);
  assert.match(text, /message 49 x+$/);
  assert.match(text, /\[… \d+ messages from the middle of the conversation left out here …\]/);
  assert.doesNotMatch(text, /message 25 /);
  assert.match(transcriptToText([user("a"), user("y".repeat(3000))], 1000), /^USER:\na\n\nUSER:\ny{3000}$/, "the last message is always there");
});

test("The summarizer asks Haiku without tools, and reports what it used", async () => {
  const claude = fakeClaude(async function* () {
    yield { ...resultMessage(false, "  ## Goal\nShip it.  "), num_turns: 1, total_cost_usd: 0.0123, usage: { input_tokens: 900, output_tokens: 80, cache_read_input_tokens: 7, cache_creation_input_tokens: 9 }, modelUsage: { "claude-haiku-5-5": {} } } as unknown as SDKMessage;
  });
  const summary = await createSummarizer(claude.query)([user("Fix the bug"), assistant("Fixed.")], new AbortController().signal);
  assert.deepEqual(summary, { text: "## Goal\nShip it.", model: "claude-haiku-5-5", usage: { responses: 1, input: 900, output: 80, cacheRead: 7, cacheWrite: 9, costUsd: 0.0123 } });
  assert.match(claude.turns[0].prompt, /^<transcript>\nUSER:\nFix the bug\n\nASSISTANT:\nFixed\.\n<\/transcript>/);
  assert.deepEqual([claude.turns[0].options.model, claude.turns[0].options.tools, claude.turns[0].options.persistSession], ["haiku", [], false]);

  await assert.rejects(createSummarizer(claude.query)([], new AbortController().signal), /nothing to summarize/);
  const failing = fakeClaude(async function* () {
    yield resultMessage(true, "Overloaded");
  });
  await assert.rejects(createSummarizer(failing.query)([user("x")], new AbortController().signal), /Overloaded/);
  const aborted = new AbortController;
  aborted.abort();
  await assert.rejects(createSummarizer(claude.query)([user("x")], aborted.signal));
});

test("What a conversation used before a summary adds up over earlier summaries", () => {
  const first = addSummaryResume({ sessionId: "s1" }, usage(1, 5), { model: "haiku", usage: usage(0.1) }, new Date(0));
  assert.deepEqual(first, [{ at: "1970-01-01T00:00:00.000Z", sessionId: "s1", before: usage(1, 5), model: "haiku", summary: usage(0.1) }]);
  assert.equal(getAppliedResume({ sessionId: "s1", summaryResumes: first }), undefined, "not while the conversation is still in the summarized session");
  assert.equal(getAppliedResume({ sessionId: "s2", summaryResumes: first }), first[0]);

  //An attempt for s2 whose new session never started is replaced by the next one
  const failed = addSummaryResume({ sessionId: "s2", summaryResumes: first }, usage(2, 3), { model: "haiku", usage: usage(0.2) });
  const second = addSummaryResume({ sessionId: "s2", summaryResumes: failed }, { ...usage(2, 3), unpricedModels: ["new-model"] }, { model: "haiku", usage: usage(0.2) });
  assert.equal(second.length, 2);
  assert.deepEqual(second[1].before, { responses: 5 + 1 + 3, input: 30, output: 60, cacheRead: 90, cacheWrite: 120, costUsd: 1 + 0.1 + 2, unpricedModels: ["new-model"] });
  assert.equal(getAppliedResume({ sessionId: "s3", summaryResumes: second }), second[1]);
});

test("The summary a session starts from is one step in the chat, with the usage when you open it", () => {
  const resume = { at: "2026-01-02T03:04:00.000Z", sessionId: "old-session", before: { ...usage(12.5, 40), input: 1234567 }, model: "claude-haiku-5-5", summary: usage(0.0456) };
  const messages = [{ ...user(getResumePrompt("## Goal\nShip <it>.")), uuid: "u1" }, { ...assistant("We were shipping it."), uuid: "a1" }];
  const [step, answer] = messagesToChatItems(messages, new Set, [], { resume, contextBefore: 412_345, contextAfter: 9_420 });
  assert.deepEqual([step.role, step.key, step.messageId], ["summary", "u1-0", undefined], "a step, that can't be forked from");
  assert.match(step.html, /^<details class="chat-summary"><summary><span class="tool__name">Resumed after a summary<\/span> <span class="chat-summary__context">context 412k → 9\.4k tokens<\/span><\/summary><table/);
  assert.match(messagesToChatItems(messages, new Set, [], { resume, contextBefore: 1_204_000 })[0].html, /context 1\.20M → … tokens/, "while Claude still answers");
  assert.match(step.html, /<th>Conversation before the summary<\/th><td>40<\/td><td>1,234,567<\/td><td>30<\/td><td>40<\/td><td>20<\/td><td>\$12\.50<\/td>/);
  assert.match(step.html, /<th>Summary \(claude-haiku-5-5\)<\/th><td>1<\/td><td>10<\/td><td>30<\/td><td>40<\/td><td>20<\/td><td>\$0\.0456<\/td>/);
  assert.match(step.html, /<code>old-session<\/code>/);
  assert.match(step.html, /<div class="chat-summary__text"><h2>Goal<\/h2>\n<p>Ship &lt;it&gt;\.<\/p>\n<\/div><\/details>$/);
  assert.doesNotMatch(step.html, /Reply with a short recap/, "not the instructions for Claude");
  assert.equal(answer.role, "assistant");

  const [bare] = messagesToChatItems(messages);
  assert.match(bare.html, /^<details class="chat-summary"><summary><span class="tool__name">Resumed after a summary<\/span><\/summary><div class="chat-summary__text">/, "without what was recorded: only the summary");
});

/** A conversation whose session has a transcript, a fake Claude running `script` and a summarizer */
async function setup(script: Script, summarize: Summarizer | null) {
  const claude = fakeClaude(script);
  const runner = new ConversationRunner({ query: claude.query, stopGraceMs: 50, summarize });
  const api = createAPI({ conversations: runner, terminals: {} as never });
  const taskId = await api.addTask({ title: "Summary", folders: [{ type: "folder", value: home }] });
  const sessionId = writeTranscript([user("Fix the bug"), assistant("Fixed it."), user("Now the docs"), assistant("Documented.")]);
  const convId = newConversationId();
  await updateState(state => {
    getTask(state, taskId).conversations.push({ id: convId, sessionId, name: "Long", prompt: "Fix the bug", started: new Date().toISOString(), startFolder: cwd, cwd, model: "opus" });
  });
  const conv = async () => getConversation(await readState(), taskId, convId);
  const status = async () => (await api.listConversations({ taskId })).find(c => c.id === convId)!;
  return { claude, runner, api, taskId, convId, sessionId, conv, status };
}

const fakeSummary: Summary = { text: "## Goal\nFix the bug and document it.", model: "claude-haiku-5-5", usage: usage(0.05) };

test("/resume-after-summary summarizes the conversation and goes on in a new session, as one turn", async () => {
  let release = () => { };
  const summarized: number[] = [];
  const summarize: Summarizer = async messages => {
    summarized.push(messages.length);
    await new Promise<void>(resolve => release = resolve);
    return fakeSummary;
  };
  const newSession = crypto.randomUUID();
  const { claude, runner, api, taskId, convId, sessionId, conv, status } = await setup(async function* (turn) {
    writeTranscript([user(turn.prompt), assistant("We fixed the bug and documented it.\n\nNext: your call.")], newSession);
    yield init(newSession, cwd);
    yield resultMessage(false, "We fixed the bug and documented it.\n\nNext: your call.");
  }, summarize);

  await assert.rejects(api.sendMessage({ taskId, convId, text: "/resume-after-summary", images: [{ mimeType: "image/png", data: "iVBORw0KGgo=" }] }), /can't take images or files/);
  await assert.rejects(api.startConversation({ taskId, prompt: "/resume-after-summary" }), /has started/);

  await api.sendMessage({ taskId, convId, text: " /resume-after-summary " });
  const summarizing = await until(runner, convId, l => l.running, "the summarizing");
  assert.deepEqual([summarizing.activity, summarizing.prompt], ["Summarizing the conversation…", "/resume-after-summary"]);
  assert.equal((await status()).status, "working");
  await eventually(async () => assert.deepEqual(summarized, [4]));
  let chat = await api.getChat({ taskId, convId });
  assert.deepEqual(chat.items.map(item => item.role), ["user", "assistant", "user", "assistant", "user"], "the conversation so far, and the command");
  assert.equal(chat.items.at(-1)!.html, "/resume-after-summary");
  await assert.rejects(api.sendMessage({ taskId, convId, text: "And another thing" }), /being summarized/);
  await assert.rejects(api.sendMessage({ taskId, convId, text: "/resume-after-summary" }), /still working/);
  assert.equal(claude.turns.length, 0, "Claude Code doesn't run yet");

  release();
  await until(runner, convId, ended, "the end of the turn");
  assert.equal(claude.turns.length, 1);
  assert.equal(parseResumePrompt(claude.turns[0].prompt), fakeSummary.text, "Claude got the summary");
  assert.deepEqual([claude.turns[0].options.resume, claude.turns[0].options.cwd, claude.turns[0].options.model], [undefined, cwd, "opus"], "in a new session, with the conversation's settings");

  const stored = await conv();
  assert.equal(stored.sessionId, newSession);
  assert.equal(stored.summaryResumes?.length, 1);
  const resume = stored.summaryResumes![0];
  assert.equal(resume.sessionId, sessionId);
  assert.deepEqual({ ...resume.before, costUsd: 0 }, { responses: 2, input: 2000, output: 400, cacheRead: 10000, cacheWrite: 600, costUsd: 0 }, "what the summarized session used");
  assert.ok(resume.before.costUsd > 0);
  assert.deepEqual([resume.model, resume.summary], [fakeSummary.model, fakeSummary.usage]);

  chat = await api.getChat({ taskId, convId });
  assert.deepEqual(chat.items.map(item => item.role), ["user", "assistant", "user", "assistant", "summary", "assistant"], "the conversation so far stays in the chat, then the summary as one step");
  assert.deepEqual(chat.items.slice(0, 4).map(item => item.html), ["Fix the bug", "<p>Fixed it.</p>\n", "Now the docs", "<p>Documented.</p>\n"]);
  assert.deepEqual(chat.items.map(item => Boolean(item.messageId)), [false, false, false, false, false, false], "what came before the summary can't be forked from");
  assert.equal(new Set(chat.items.map(item => item.key)).size, 6);
  const step = chat.items[4];
  assert.match(step.html, /<summary><span class="tool__name">Resumed after a summary<\/span> <span class="chat-summary__context">context 6\.5k → 6\.5k tokens<\/span><\/summary>/, "the context before and after, the costs only inside");
  assert.match(step.html, /<td>\$0\.0500<\/td>/);
  assert.match(step.html, /Fix the bug and document it\./);
  assert.equal(chat.turns.length, 3, "the turns before the summary keep their usage");
  assert.equal(chat.turns[1].total.responses, 2);
  assert.deepEqual([chat.turns[2].total.responses, chat.turns[2].total.costUsd], [1, chat.turns[2].turn.costUsd], "after the summary the usage starts again");
  assert.equal(chat.turns[2].messageId, step.key.replace(/-0$/, ""), "the $ comes after the turn of the step");
  assert.deepEqual((await getConversationChatItems(stored)).map(item => item.role), chat.items.map(item => item.role), "the log has the whole conversation too");
  assert.equal((await status()).status, "done");
});

test("Stopping while the summary is written, or a summary that fails, leaves the conversation in its session", async () => {
  let fail: (e: Error) => void = () => { };
  let calls = 0;
  const summarize: Summarizer = (_messages, signal) => new Promise<Summary>((_resolve, reject) => {
    calls++;
    fail = reject;
    signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
  const { claude, runner, api, taskId, convId, sessionId, conv, status } = await setup(async function* () {
    yield resultMessage();
  }, summarize);

  await api.sendMessage({ taskId, convId, text: "/resume-after-summary" });
  await until(runner, convId, l => l.running);
  assert.equal((await status()).canStop, true);
  await api.stopConversation({ taskId, convId });
  let live = await until(runner, convId, ended);
  assert.equal(live.error, "", "stopping isn't an error");
  assert.deepEqual([(await conv()).sessionId, (await conv()).summaryResumes], [sessionId, undefined]);

  const callsBefore = calls;
  await api.sendMessage({ taskId, convId, text: "/resume-after-summary" });
  await until(runner, convId, l => l.running);
  await eventually(async () => assert.equal(calls, callsBefore + 1));
  fail(new Error("the model didn't answer within 5 minutes"));
  live = await until(runner, convId, ended);
  assert.equal(live.error, "Cannot summarize the conversation: the model didn't answer within 5 minutes");
  await eventually(async () => assert.equal((await status()).status, "error"));
  assert.equal((await conv()).sessionId, sessionId);
  assert.equal(claude.turns.length, 0);
  assert.deepEqual((await api.getChat({ taskId, convId })).items.map(item => item.role), ["user", "assistant", "user", "assistant"], "the chat is as it was");
});

test("/resume-after-summary needs a summarizer and a conversation that has started", async () => {
  const { api, taskId, convId } = await setup(async function* () {
    yield resultMessage();
  }, null);
  await assert.rejects(api.sendMessage({ taskId, convId, text: "/resume-after-summary" }), /isn't available/);

  const started = await setup(async function* () {
    yield resultMessage();
  }, async () => fakeSummary);
  await updateState(state => {
    getConversation(state, started.taskId, started.convId).sessionId = "";
  });
  await assert.rejects(started.api.sendMessage({ taskId: started.taskId, convId: started.convId, text: "/resume-after-summary" }), /nothing to summarize/);
});
