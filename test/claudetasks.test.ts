/* Tests for Claude's own task list (claudetasks.ts): the setting claudeTasks and what it means for a Claude Code
   process, deriving the list from a transcript, and the list following a turn of a scripted fake Claude (see
   fakeclaude.ts). They run against a temporary data folder and Claude configuration folder */

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { fakeClaude, init, resultMessage, type Script } from "./fakeclaude.ts";
import { until, type LiveState } from "./helpers.ts";
import type { TranscriptMessage } from "../src/server/chatmodel.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
const configDir = mkdtempSync(path.join(os.tmpdir(), "hooivork-tasks-"));
after(() => {
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  rmSync(configDir, { recursive: true, force: true, maxRetries: 5 });
});
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
process.env.CLAUDE_CONFIG_DIR = configDir; //before the SDK is loaded, as it may remember the folder

const { ConversationRunner } = await import("../src/server/conversations.ts");
const { createAPI } = await import("../src/server/api.ts");
const { readSettings, updateSettings } = await import("../src/server/settings.ts");
const { deriveTasks, getTaskToolOptions } = await import("../src/server/claudetasks.ts");
const { messagesToChatItems } = await import("../src/server/chatmodel.ts");

const ended = (live: LiveState) => !live.running;

/* The messages of a transcript, as Claude Code writes them (checked against a real run with SDK 0.3.355) */
let nextCall = 0;
const human = (text: string) => ({ type: "user", message: { role: "user", content: text }, origin: { kind: "human" } });
const call = (name: string, input: Record<string, unknown>, id = `toolu_${++nextCall}`) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const result = (of: { message: { content: Array<{ id: string }> } }, content: string, extra: Record<string, unknown> = {}) =>
  ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: of.message.content[0].id, content, ...extra.is_error ? { is_error: true } : {} }] }, ...extra.toolUseResult ? { toolUseResult: extra.toolUseResult } : {} });
/** A TaskCreate call and its result */
function create(id: string, subject: string, activeForm?: string) {
  const use = call("TaskCreate", { subject, description: `About ${subject}`, ...activeForm ? { activeForm } : {} });
  return [use, result(use, `Task #${id} created successfully: ${subject}`, { toolUseResult: { task: { id, subject } } })];
}
/** A TaskUpdate call and its result */
function update(taskId: string, changes: Record<string, unknown>) {
  const use = call("TaskUpdate", { taskId, ...changes });
  return [use, result(use, `Updated task #${taskId} ${Object.keys(changes).join(", ")}`, { toolUseResult: { success: true, taskId } })];
}
const derive = (...messages: unknown[]) => deriveTasks(messages.flat() as TranscriptMessage[]).map(task => `${task.id} ${task.status} ${task.subject}${task.activeForm ? ` (${task.activeForm})` : ""}`);

test("The setting claudeTasks is off by default, and only true or false", async () => {
  assert.equal((await readSettings()).claudeTasks, false);
  assert.equal((await updateSettings({ claudeTasks: true })).claudeTasks, true);
  await assert.rejects(updateSettings({ claudeTasks: "yes" as never }), /Invalid value for setting 'claudeTasks'/);
  assert.equal((await updateSettings({ claudeTasks: false })).claudeTasks, false);
});

test("Claude only gets the task tools with the setting, whatever the environment says", () => {
  const env = { PATH: "/bin", CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" };
  assert.deepEqual(getTaskToolOptions(false, env), { env: { PATH: "/bin" }, disallowedTools: ["TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "TodoWrite"] });
  assert.deepEqual(getTaskToolOptions(true, { PATH: "/bin", CLAUDE_CODE_ENABLE_TODO_TOOLS: "0" }), { env: { PATH: "/bin", CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" }, disallowedTools: [] });
  assert.deepEqual(env, { PATH: "/bin", CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" }, "the environment it got is left as it was");
  //Background tasks and subagents are never taken away
  for (const name of ["TaskStop", "TaskOutput", "Task", "Agent"])
    assert.ok(!getTaskToolOptions(false, {}).disallowedTools.includes(name), name);
});

test("The task list follows Claude's TaskCreate and TaskUpdate calls", () => {
  const start = [human("Build it"), ...create("1", "Write the code", "Writing the code"), ...create("2", "Run the tests"), ...create("3", "Update the docs")];
  assert.deepEqual(derive(start), ["1 pending Write the code (Writing the code)", "2 pending Run the tests", "3 pending Update the docs"]);
  assert.deepEqual(derive(start, update("1", { status: "in_progress" })), ["1 in_progress Write the code (Writing the code)", "2 pending Run the tests", "3 pending Update the docs"]);
  //Done, renamed, and deleted
  const later = [...start, ...update("1", { status: "completed" }), ...update("2", { subject: "Run all tests", activeForm: "Running all tests", status: "in_progress" }), ...update("3", { status: "deleted" })];
  assert.deepEqual(derive(later), ["1 completed Write the code (Writing the code)", "2 in_progress Run all tests (Running all tests)"]);
  //An update of a task that isn't there, or with a status that doesn't exist, changes nothing
  assert.deepEqual(derive(later, update("9", { status: "completed" }), update("2", { status: "paused" })), derive(later));
  //The list stays while there is work left, also over your messages
  assert.deepEqual(derive(later, human("And now?")), derive(later));
  assert.deepEqual(derive(), []);
  assert.deepEqual(derive(human("Hi"), { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Hello" }] } }), []);
});

test("Calls that failed or have no result yet don't count", () => {
  const failedCreate = call("TaskCreate", { subject: "Never made" });
  const failedUpdate = call("TaskUpdate", { taskId: "1", status: "completed" });
  const refused = call("TaskUpdate", { taskId: "1", status: "completed" });
  const notFound = call("TaskUpdate", { taskId: "1", status: "completed" });
  const waiting = call("TaskUpdate", { taskId: "1", status: "completed" });
  assert.deepEqual(derive(
    create("1", "Write the code"),
    failedCreate, result(failedCreate, "Permission denied", { is_error: true }),
    failedUpdate, result(failedUpdate, "Something went wrong", { is_error: true }),
    refused, result(refused, "Could not update", { toolUseResult: { success: false } }),
    notFound, result(notFound, "Task not found"),
    waiting
  ), ["1 pending Write the code"]);
  //A result without an id, or of another tool, is ignored
  const odd = call("TaskCreate", { subject: "No id" });
  const other = call("Bash", { command: "echo Task #7 created" });
  assert.deepEqual(derive(odd, result(odd, "ok"), other, result(other, "Task #7 created successfully: x")), []);
  //Without the text (an older Claude Code), the id Claude Code stored with the result counts
  const stored = call("TaskCreate", { subject: "Stored id" });
  assert.deepEqual(derive(stored, result(stored, "Created", { toolUseResult: { task: { id: "4" } } })), ["4 pending Stored id"]);
});

test("A subagent's task calls aren't Claude's", () => {
  const sub = (message: object) => ({ ...message, parent_tool_use_id: "toolu_agent" });
  const [use, done] = create("1", "The subagent's own");
  assert.deepEqual(derive(create("1", "Claude's own"), sub(use), sub(done), update("1", { status: "in_progress" }).map(sub)), ["1 pending Claude's own"]);
});

test("TaskList's result is the list as Claude Code has it", () => {
  const listed = call("TaskList", {});
  assert.deepEqual(derive(
    create("1", "Write the code", "Writing the code"), create("2", "Run the tests"),
    listed, result(listed, "#1 [completed] Write the code\n#3 [in_progress] Deploy it")
  ), ["1 completed Write the code (Writing the code)", "3 in_progress Deploy it"]);
  const structured = call("TaskList", {});
  assert.deepEqual(derive(create("1", "Write the code"), structured, result(structured, "whatever", { toolUseResult: { tasks: [{ id: "2", subject: "Only this", status: "pending", blockedBy: [] }] } })), ["2 pending Only this"]);
  //A result that isn't a list leaves it alone
  const odd = call("TaskList", {});
  assert.deepEqual(derive(create("1", "Write the code"), odd, result(odd, "Something else")), ["1 pending Write the code"]);
});

test("A finished list goes with your next message, and a new list replaces the old one", () => {
  const finished = [...create("1", "Write the code"), ...create("2", "Run the tests"), ...update("1", { status: "completed" }), ...update("2", { status: "completed" })];
  assert.deepEqual(derive(finished), ["1 completed Write the code", "2 completed Run the tests"], "still there when the turn ends");
  assert.deepEqual(derive(finished, human("Thanks, now the docs")), []);
  assert.deepEqual(derive(finished, human("Now the docs"), create("3", "Update the docs")), ["3 pending Update the docs"], "several lists in a row");
  //Claude Code starts a new list (eg. in a fork, where it has none): its ids start again
  assert.deepEqual(derive(create("1", "Write the code"), create("2", "Run the tests"), update("1", { status: "in_progress" }), create("1", "Something new")), ["1 pending Something new"]);
});

test("The chat names the task in a task call", () => {
  const items = messagesToChatItems([...create("1", "Write the code"), ...update("1", { status: "in_progress" })] as TranscriptMessage[]);
  assert.deepEqual(items.map(item => item.tool?.name), ["TaskCreate", "TaskUpdate"]);
  assert.match(items[0].html, /<span class="tool__name">TaskCreate<\/span> <code>Write the code<\/code>/);
  assert.match(items[1].html, /<span class="tool__name">TaskUpdate<\/span> <code>#1 in_progress<\/code>/);
});

const cwd = "/work/tasks";

/** Write (or replace) the transcript of `sessionId`, as Claude Code would have it after `entries` */
function writeTranscript(sessionId: string, entries: unknown[]) {
  const folder = path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(folder, { recursive: true });
  let parentUuid: string | null = null;
  const lines = (entries as Array<Record<string, unknown>>).map((entry, idx) => {
    const uuid = `00000000-0000-4000-8000-${String(idx).padStart(12, "0")}`;
    const line = { parentUuid, isSidechain: false, sessionId, cwd, uuid, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, idx)).toISOString(), userType: "external", ...entry };
    parentUuid = uuid;
    return JSON.stringify(line);
  });
  writeFileSync(path.join(folder, `${sessionId}.jsonl`), lines.join("\n") + "\n");
}

async function setup(script: Script) {
  const claude = fakeClaude(script);
  const runner = new ConversationRunner({ query: claude.query, stopGraceMs: 50, titlePollMs: 10 });
  const api = createAPI({ conversations: runner });
  const workspaceId = await api.addWorkspace({ title: "Tasks", folders: [{ type: "folder", value: home }] });
  const convId = await api.startConversation({ workspaceId, prompt: "Go" });
  const chat = () => api.getChat({ workspaceId, convId });
  return { claude, runner, api, workspaceId, convId, chat };
}

test("A conversation starts Claude Code with the task tools only with the setting claudeTasks", async () => {
  const saved = process.env.CLAUDE_CODE_ENABLE_TODO_TOOLS;
  process.env.CLAUDE_CODE_ENABLE_TODO_TOOLS = "1"; //the shell that started Hooivork had it
  await updateSettings({ claudeTasks: false });
  const { claude, runner, api, workspaceId, convId } = await setup(async function* () {
    yield init("fake-session-tasksetting", home);
    yield resultMessage(false, "Done");
  });
  try {
    await until(runner, convId, ended, "the end of the first turn");
    const off = claude.turns[0].options;
    assert.deepEqual(off.disallowedTools, ["TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "TodoWrite"]);
    assert.equal(off.env?.CLAUDE_CODE_ENABLE_TODO_TOOLS, undefined, "not inherited");
    assert.ok(off.env?.PATH, "the rest of the environment is there");

    //It applies when Claude Code next starts for the conversation
    await updateSettings({ claudeTasks: true });
    await api.sendMessage({ workspaceId, convId, text: "Again" });
    await until(runner, convId, ended, "the end of the second turn");
    const on = claude.turns.at(-1)!.options;
    assert.equal(on.env?.CLAUDE_CODE_ENABLE_TODO_TOOLS, "1");
    assert.equal(on.disallowedTools, undefined);
    assert.equal(on.env?.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD, "1", "with what it had before");
  } finally {
    await updateSettings({ claudeTasks: false });
    if (saved === undefined)
      delete process.env.CLAUDE_CODE_ENABLE_TODO_TOOLS;
    else
      process.env.CLAUDE_CODE_ENABLE_TODO_TOOLS = saved;
  }
});

test("The task list follows a running turn, and is still there after it", async () => {
  const sessionId = crypto.randomUUID();
  const steps: Array<() => void> = [];
  const step = () => new Promise<void>(resolve => steps.push(resolve));
  const transcript: unknown[] = [human("Go")];
  const { runner, convId, chat } = await setup(async function* () {
    yield init(sessionId, cwd);
    //Claude Code writes each message to the transcript and sends it
    for (const messages of [create("1", "Write the code", "Writing the code"), create("2", "Run the tests"), update("1", { status: "in_progress" }), update("1", { status: "completed" })]) {
      await step();
      for (const message of messages) {
        transcript.push(message);
        writeTranscript(sessionId, transcript);
        yield message as SDKMessage;
      }
    }
    await step();
    yield resultMessage(false, "Done");
  });
  await until(runner, convId, l => l.running, "the turn");
  const tasks = async () => (await chat()).tasks.map(task => `${task.id} ${task.status} ${task.subject}`);
  /** Let Claude take its next step, and wait for the chat to be told that the transcript changed */
  const next = async () => {
    const version = runner.getLive(convId).transcriptVersion;
    while (!steps.length)
      await new Promise(resolve => setTimeout(resolve, 5));
    steps.shift()!();
    await until(runner, convId, l => l.transcriptVersion >= version + 2 || !l.running, "the next messages");
  };
  assert.deepEqual(await tasks(), [], "no tasks, no bar");
  await next();
  assert.deepEqual(await tasks(), ["1 pending Write the code"]);
  await next();
  await next();
  assert.deepEqual(await tasks(), ["1 in_progress Write the code", "2 pending Run the tests"]);
  assert.equal((await chat()).tasks[0].activeForm, "Writing the code");
  await next();
  assert.deepEqual(await tasks(), ["1 completed Write the code", "2 pending Run the tests"]);
  await next();
  await until(runner, convId, ended, "the end of the turn");
  //From the transcript alone: as after a reload or a restart of the backend
  assert.deepEqual(await tasks(), ["1 completed Write the code", "2 pending Run the tests"]);
  //The calls are one line in the chat
  const { groupToolCalls, isToolGroup } = await import("../src/shared/toolgroups.ts");
  const groups = groupToolCalls((await chat()).items).filter(isToolGroup);
  assert.deepEqual(groups.map(group => group.summary), ["Updated its tasks"]);
});
