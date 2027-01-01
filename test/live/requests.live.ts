/* Live tests: questions and permission requests with the real Claude, through the Agent SDK. They use your Claude
   login and cost a little (Haiku), take a while and depend on what the model does, so they are not part of
   `npm test`. Run them with `npm run test:live`.

   They run against a temporary data folder and working folder, and with persistSession: false, so they leave no
   transcripts in ~/.claude. Only the test of Claude's title needs a kept session: it removes its transcript itself. */

import { query as sdkQuery, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { after, test } from "node:test";
import type { QueryControls, QueryFunction } from "../../src/server/conversations.ts";
import type { PromptImage } from "../../src/shared/images.ts";
import { eventually, until } from "../helpers.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-live-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { ConversationRunner, getSessionTitle } = await import("../../src/server/conversations.ts");
const { createAPI } = await import("../../src/server/api.ts");

const model = process.env.HOOIVORK_LIVE_MODEL || "haiku";
const turnTimeout = 120_000;

/** Start a conversation with the real Claude in a fresh working folder. `results` gets the final text of each turn.
    With `persist`, Claude keeps the session (and gives it a title): remove it with removeTranscripts(). With
    `extraFiles`, the workspace gets a second folder with these files. `images` go along with the prompt.
    `startModel`: the model, if not the one for all live tests */
async function start(prompt: string, persist = false, extraFiles?: Record<string, string>, images?: PromptImage[], startModel = model) {
  const results: string[] = [];
  const thinking: string[] = []; //the text of Claude's thinking blocks
  const texts: string[] = []; //Claude's text blocks, and its tool calls as "tool: <name> <input>"
  const query: QueryFunction = params => {
    const sdk = sdkQuery({ ...params, options: { ...params.options, persistSession: persist } });
    const messages = (async function* () {
      for await (const msg of sdk as AsyncIterable<SDKMessage>) {
        if (msg.type === "result")
          results.push("result" in msg ? msg.result : msg.subtype);
        if (msg.type === "assistant")
          for (const block of msg.message.content)
            if (block.type === "thinking")
              thinking.push(block.thinking);
            else if (block.type === "text")
              texts.push(block.text);
            else if (block.type === "tool_use")
              texts.push(`tool: ${block.name} ${JSON.stringify(block.input)}`);
        yield msg;
      }
    })();
    //cancelAsyncMessage isn't in the SDK's types (see QueryControls)
    const { cancelAsyncMessage } = sdk as unknown as Required<QueryControls>;
    return Object.assign(messages, { setPermissionMode: sdk.setPermissionMode.bind(sdk), setModel: sdk.setModel.bind(sdk), cancelAsyncMessage: cancelAsyncMessage.bind(sdk) });
  };
  const runner = new ConversationRunner({ query, sessionTitle: persist ? getSessionTitle : null });
  const api = createAPI({ conversations: runner });
  const cwd = path.join(home, `work-${Math.random().toString(36).slice(2)}`);
  mkdirSync(cwd);
  const folders = [{ type: "folder", value: cwd }];
  if (extraFiles) {
    const extra = path.join(home, `extra-${Math.random().toString(36).slice(2)}`);
    mkdirSync(extra);
    for (const [name, text] of Object.entries(extraFiles))
      writeFileSync(path.join(extra, name), text);
    folders.push({ type: "folder", value: extra });
  }
  const workspaceId = await api.addWorkspace({ title: "Live test", folders });
  const convId = await api.startConversation({ workspaceId, prompt, images, model: startModel });
  const wait = (what: string, match: Parameters<typeof until>[2]) => until(runner, convId, match, what, turnTimeout);
  return { runner, api, workspaceId, convId, cwd, results, thinking, texts, wait };
}

test("With showThinking, Claude's thinking comes with a summary", { timeout: turnTimeout }, async () => {
  const { updateSettings } = await import("../../src/server/settings.ts");
  await updateSettings({ showThinking: true });
  try {
    const { results, thinking, wait } = await start("Is 8633 a prime number? Think it through carefully, then answer with only yes or no.");
    await wait("the answer", l => !l.running);
    assert.match(results[0] ?? "", /no/i);
    assert.ok(thinking.some(text => text.trim()), `expected a thinking summary, got ${JSON.stringify(thinking)}`);
  } finally {
    await updateSettings({ showThinking: true });
  }
});

test("Claude asks questions with AskUserQuestion and gets the answers", { timeout: 2 * turnTimeout }, async () => {
  const { api, workspaceId, convId, results, wait } = await start(
    "Use your AskUserQuestion tool to ask me one question: my favourite colour, with the options Red and Blue. "
    + "After I answer, reply with only the colour I chose and nothing else.");

  const live = await wait("the question", l => l.requests.length > 0 || !l.running);
  const request = live.requests[0];
  assert.equal(request?.kind, "question", `expected a question, got ${JSON.stringify(live)}`);
  assert.ok(request.kind === "question");
  const question = request.questions[0];
  assert.deepEqual(question.options.map(o => o.label).sort(), ["Blue", "Red"]);

  await api.answerRequest({ workspaceId, convId, requestId: request.id, allow: true, answers: { [question.question]: "Blue" } });
  const done = await wait("the end of the turn", l => !l.running);
  assert.equal(done.error, "");
  assert.match(results.at(-1) ?? "", /blue/i);
});

test("Claude follows the CLAUDE.md in the workspace's other folders", { timeout: turnTimeout }, async () => {
  const { wait, results } = await start("What is the project codeword? Answer with only the codeword, without using any tools.", false,
    { "CLAUDE.md": "# Project instructions\n\nThe project codeword is PINEAPPLE-42. Give it when asked for the project codeword.\n" });
  const done = await wait("the end of the turn", l => !l.running);
  assert.equal(done.error, "");
  assert.match(results.at(-1) ?? "", /PINEAPPLE-42/);
});

test("A tool that needs permission waits for it, and a denial stops it", { timeout: 2 * turnTimeout }, async () => {
  const { api, workspaceId, convId, cwd, wait } = await start(
    "Run exactly this shell command with the Bash tool: touch denied.txt. If it is denied, don't try anything else, just say so.");

  const live = await wait("the permission request", l => l.requests.length > 0 || !l.running);
  const request = live.requests[0];
  assert.equal(request?.kind, "permission", `expected a permission request, got ${JSON.stringify(live)}`);
  assert.ok(request.kind === "permission");
  assert.equal(request.toolName, "Bash");
  assert.match(request.detailHtml, /touch denied\.txt/);

  await api.answerRequest({ workspaceId, convId, requestId: request.id, allow: false, message: "Not now" });
  const done = await wait("the end of the turn", l => !l.running);
  assert.equal(done.error, "");
  assert.equal(existsSync(path.join(cwd, "denied.txt")), false);
});

test("Allowing a tool lets it run", { timeout: 2 * turnTimeout }, async () => {
  const { api, workspaceId, convId, cwd, wait } = await start("Run exactly this shell command with the Bash tool: touch allowed.txt");

  const live = await wait("the permission request", l => l.requests.length > 0 || !l.running);
  const request = live.requests[0];
  assert.equal(request?.kind, "permission", `expected a permission request, got ${JSON.stringify(live)}`);
  await api.answerRequest({ workspaceId, convId, requestId: request.id, allow: true });
  await wait("the end of the turn", l => !l.running);
  assert.equal(existsSync(path.join(cwd, "allowed.txt")), true);
});

test("Always allow saves Claude Code's suggested rule, so the next turn doesn't ask", { timeout: 3 * turnTimeout }, async () => {
  const command = "touch always.txt";
  //The second turn resumes the session, so it has to be kept
  const { api, workspaceId, convId, cwd, wait } = await start(`Run exactly this shell command with the Bash tool: ${command}`, true);
  try {
    const live = await wait("the permission request", l => l.requests.length > 0 || !l.running);
    const request = live.requests[0];
    assert.equal(request?.kind, "permission", `expected a permission request, got ${JSON.stringify(live)}`);
    assert.ok(request.kind === "permission");
    assert.ok(request.alwaysAllow.length > 0, "expected suggestions for Always allow");
    await api.answerRequest({ workspaceId, convId, requestId: request.id, allow: true, always: true });
    await wait("the end of the turn", l => !l.running);
    assert.equal(existsSync(path.join(cwd, "always.txt")), true);
    const settings = readFileSync(path.join(cwd, ".claude", "settings.local.json"), "utf8");
    assert.match(settings, /Bash\(touch/, settings);

    //The Claude Code of the next turn reads the rule from the local settings
    rmSync(path.join(cwd, "always.txt"));
    await api.sendMessage({ workspaceId, convId, text: `Run exactly the same command again with the Bash tool: ${command}` });
    const second = await wait("the end of the second turn", l => l.requests.length > 0 || !l.running);
    assert.deepEqual(second.requests, []);
    assert.equal(second.error, "");
    assert.equal(existsSync(path.join(cwd, "always.txt")), true);
  } finally {
    removeTranscripts(cwd);
  }
});

test("A message sent while Claude works reaches the running turn", { timeout: 2 * turnTimeout }, async () => {
  const { runner, api, workspaceId, convId, results, wait } = await start("Run exactly this shell command with the Bash tool: touch steer.txt. Then reply with only the word done.");
  let turnsEnded = 0;
  runner.on("turnEnded", (_workspaceId, id) => id === convId && ++turnsEnded);

  const live = await wait("the permission request", l => l.requests.length > 0 || !l.running);
  assert.equal(live.requests[0]?.kind, "permission", `expected a permission request, got ${JSON.stringify(live)}`);
  await api.sendMessage({ workspaceId, convId, text: "Also end your reply with the word BANANA." });
  assert.equal(runner.getLive(convId).queued.length, 1);
  await api.answerRequest({ workspaceId, convId, requestId: live.requests[0].id, allow: true });
  const done = await wait("the end of the turn", l => !l.running);
  assert.equal(done.error, "");
  assert.deepEqual(done.queued, []);
  assert.match(results.at(-1) ?? "", /banana/i);
  assert.equal(turnsEnded, 1);
});

test("A message Claude hasn't read yet can be cancelled", { timeout: 2 * turnTimeout }, async () => {
  const { runner, api, workspaceId, convId, results, wait } = await start("Run exactly this shell command with the Bash tool: touch cancel.txt. Then reply with only the word done.");
  const live = await wait("the permission request", l => l.requests.length > 0 || !l.running);
  assert.equal(live.requests[0]?.kind, "permission", `expected a permission request, got ${JSON.stringify(live)}`);
  await api.sendMessage({ workspaceId, convId, text: "Also end your reply with the word KIWI." });
  await api.sendMessage({ workspaceId, convId, text: "Also end your reply with the word BANANA." });
  const [kiwi] = runner.getLive(convId).queued;
  assert.deepEqual(await api.cancelQueuedMessage({ workspaceId, convId, messageId: kiwi.id }), { text: "Also end your reply with the word KIWI.", images: [], files: [] });
  assert.deepEqual(runner.getLive(convId).queued.map(q => q.text), ["Also end your reply with the word BANANA."]);
  await api.answerRequest({ workspaceId, convId, requestId: live.requests[0].id, allow: true });
  const done = await wait("the end of the turn", l => !l.running);
  assert.equal(done.error, "");
  assert.match(results.join("\n"), /banana/i);
  assert.doesNotMatch(results.join("\n"), /kiwi/i);
});

/** A PNG of `size` by `size` pixels in one colour */
function solidPNG(size: number, [r, g, b]: [number, number, number]) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8); //8 bits per channel, RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => [r, g, b]).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(Array(size).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}

test("Claude sees the images sent along with a message", { timeout: 2 * turnTimeout }, async () => {
  //One turn: without a kept session (persistSession: false) a second turn can't resume the first
  const data = solidPNG(64, [220, 0, 0]).toString("base64");
  const { results, wait } = await start("What colour is this image? Answer with only the colour name, without using any tools.", false, undefined, [{ mimeType: "image/png", data }]);
  const done = await wait("the end of the turn", l => !l.running);
  assert.equal(done.error, "");
  assert.match(results.at(-1) ?? "", /red/i);
});

test("Claude reads the files sent along with a message without asking", { timeout: 2 * turnTimeout }, async () => {
  const file = (name: string, text: string) => ({ name, data: Buffer.from(text).toString("base64") });
  const { runner, api, workspaceId, results, wait } = await start("Reply with only the word ready.");
  await wait("the end of the turn", l => !l.running);

  //A new conversation started with a file: its folder is there before Claude Code starts
  const started = await api.startConversation({ workspaceId, prompt: "What is the codeword in the attached file? Reply with only the codeword.", files: [file("codeword.txt", "The codeword is MANGO-17.\n")], model });
  const first = await until(runner, started, l => l.requests.length > 0 || !l.running, "the end of the first turn", turnTimeout);
  assert.deepEqual(first.requests, [], "reading the file needs no permission");
  assert.equal(first.error, "");
  assert.match(results.at(-1) ?? "", /MANGO-17/); //the runner of the first conversation, so its results

  //Sent while Claude Code runs, which started before the conversation had a folder with files
  const steering = await start("Run exactly this shell command with the Bash tool: touch files.txt. Then reply with only the word done.");
  const live = await steering.wait("the permission request", l => l.requests.length > 0 || !l.running);
  assert.equal(live.requests[0]?.kind, "permission", `expected a permission request, got ${JSON.stringify(live)}`);
  await steering.api.sendMessage({ workspaceId: steering.workspaceId, convId: steering.convId, text: "Also read the attached file and end your reply with the codeword in it.", files: [file("other.txt", "The codeword is PAPAYA-23.\n")] });
  await steering.api.answerRequest({ workspaceId: steering.workspaceId, convId: steering.convId, requestId: live.requests[0].id, allow: true });
  const done = await steering.wait("the end of the turn", l => l.requests.length > 0 || !l.running);
  assert.deepEqual(done.requests, [], "reading the file needs no permission");
  assert.equal(done.error, "");
  assert.match(steering.results.join("\n"), /PAPAYA-23/);
});

test("Stopping while Claude waits for an answer ends the turn cleanly", { timeout: 2 * turnTimeout }, async () => {
  const { api, workspaceId, convId, wait } = await start("Use your AskUserQuestion tool to ask me whether I prefer tea or coffee.");

  const live = await wait("the question", l => l.requests.length > 0 || !l.running);
  assert.equal(live.requests[0]?.kind, "question", `expected a question, got ${JSON.stringify(live)}`);
  await api.stopConversation({ workspaceId, convId });
  const done = await wait("the end of the turn", l => !l.running);
  assert.equal(done.error, "");
  assert.equal((await api.listConversations({ workspaceId })).find(c => c.id === convId)?.status, "done");
});

test("After a background task, Claude can still ask questions", { timeout: 4 * turnTimeout }, async () => {
  const { runner, api, workspaceId, convId, results, wait } = await start(
    "Run the shell command `sleep 3` with the Bash tool, with run_in_background set to true. Then end your turn right "
    + "away, without waiting for it. When you're told that it finished, use your AskUserQuestion tool to ask me one "
    + "question: my favourite colour, with the options Red and Blue. After I answer, reply with only that colour.");

  //Allow the background command, then the turn ends while it runs
  let live = await wait("the permission request", l => l.requests.length > 0 || !l.running);
  if (live.requests[0]?.kind === "permission")
    await api.answerRequest({ workspaceId, convId, requestId: live.requests[0].id, allow: true });
  await wait("the end of the first turn", l => !l.running);

  //Claude Code continues by itself when the command ended
  live = await wait("the question", l => l.requests.length > 0);
  const request = live.requests[0];
  assert.equal(request.kind, "question", `expected a question, got ${JSON.stringify(live)}`);
  assert.ok(request.kind === "question");
  await api.answerRequest({ workspaceId, convId, requestId: request.id, allow: true, answers: { [request.questions[0].question]: "Blue" } });
  const done = await wait("the end of the last turn", l => !l.running && /blue/i.test(results.at(-1) ?? ""));
  assert.equal(done.error, "");
  assert.equal(runner.getLive(convId).requests.length, 0);
});

test("The permission mode and model can be changed while Claude waits for permission", { timeout: 2 * turnTimeout }, async () => {
  const { api, workspaceId, convId, cwd, wait } = await start("Run exactly this shell command with the Bash tool: touch changed.txt");

  const live = await wait("the permission request", l => l.requests.length > 0 || !l.running);
  const request = live.requests[0];
  assert.equal(request?.kind, "permission", `expected a permission request, got ${JSON.stringify(live)}`);

  await assert.rejects(api.updateConversation({ workspaceId, convId, permissionMode: "bypassPermissions" }), /bypassPermissions/);
  await api.updateConversation({ workspaceId, convId, permissionMode: "acceptEdits", model });
  const row = (await api.listConversations({ workspaceId })).find(c => c.id === convId);
  assert.ok(row);
  assert.equal(row.permissionMode, "acceptEdits");

  await api.answerRequest({ workspaceId, convId, requestId: request.id, allow: true });
  const done = await wait("the end of the turn", l => !l.running);
  assert.equal(done.error, "");
  assert.equal(existsSync(path.join(cwd, "changed.txt")), true);
});

/** Remove the transcripts Claude kept for a working folder in ~/.claude/projects */
function removeTranscripts(cwd: string) {
  const projects = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
  for (const dir of readdirSync(projects))
    if (dir.endsWith(path.basename(cwd)))
      rmSync(path.join(projects, dir), { recursive: true, force: true });
}

test("A conversation's name follows the title Claude gives it", { timeout: 2 * turnTimeout }, async () => {
  const { api, workspaceId, convId, cwd, wait } = await start("Explain in two sentences why the sky is blue.", true);
  try {
    await wait("the end of the turn", l => !l.running);
    const name = async () => (await api.listConversations({ workspaceId })).find(c => c.id === convId)?.name;
    const deadline = Date.now() + 10_000;
    while (await name() === "Live test #1" && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 200));
    const title = await name();
    assert.notEqual(title, "Live test #1", "the name should have become Claude's title");
    assert.notEqual(title, "Explain in two sentences why the sky is blue.", "the first prompt is no title");
  } finally {
    removeTranscripts(cwd);
  }
});

test("Claude drafts a new conversation in another workspace without starting it, and without asking", { timeout: 2 * turnTimeout }, async () => {
  const setupApi = createAPI({ conversations: {} as never });
  const frontendId = await setupApi.addWorkspace({ title: "Frontend redesign", folders: [{ type: "folder", value: home }] });
  const { api, wait } = await start("Prepare a new conversation in the 'Frontend redesign' workspace that asks to make the header sticky. Don't do the work here.");
  const done = await wait("the end of the turn", l => !l.running);
  assert.equal(done.error, "");
  assert.deepEqual(done.requests, []);
  const draft = Object.entries(await api.getDrafts({ workspaceId: frontendId })).find(([id]) => id.startsWith("new-"))?.[1];
  assert.ok(draft, "expected a draft for a new conversation in the Frontend redesign workspace");
  assert.match(draft.text, /sticky/i);
  assert.deepEqual(await api.listConversations({ workspaceId: frontendId }), [], "the conversation isn't started");
});

test("Claude archives the conversation with archive_conversation when asked to, and only then", { timeout: 2 * turnTimeout }, async () => {
  const statusOf = async (api: Awaited<ReturnType<typeof start>>["api"], workspaceId: string, convId: string) =>
    (await api.listConversations({ workspaceId })).find(c => c.id === convId)!;

  const asked = await start("We're done here. Please archive this conversation.");
  const done = await asked.wait("the end of the turn", l => !l.running);
  assert.equal(done.error, "");
  for (let tries = 0; (await statusOf(asked.api, asked.workspaceId, asked.convId)).status !== "archived" && tries < 50; ++tries)
    await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await statusOf(asked.api, asked.workspaceId, asked.convId)).status, "archived", `final message: ${asked.results.at(-1)}`);

  const notAsked = await start("Reply with only the word hi.");
  await notAsked.wait("the end of the turn", l => !l.running);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal((await statusOf(notAsked.api, notAsked.workspaceId, notAsked.convId)).status, "done");
});

test("Claude leaves a step only the user can do with leave_for_user, and not what it did itself", { timeout: 2 * turnTimeout }, async () => {
  const left = async (s: Awaited<ReturnType<typeof start>>) => (await s.api.listConversations({ workspaceId: s.workspaceId })).find(c => c.id === s.convId)!;

  const leaving = await start(
    "I just generated a new deploy token for our registry: it is 'tok-live-test-123' (a fake one, for a test). You have no access to my password manager, "
    + "so I have to store it there myself later, and I must not forget that. Don't run any commands or edit files: just wrap up. Reply in one or two sentences.");
  const done = await leaving.wait("the end of the turn", l => !l.running);
  assert.equal(done.error, "");
  const row = await left(leaving);
  assert.ok(leaving.texts.some(text => text.startsWith("tool: mcp__hooivork__leave_for_user")), `expected a call of leave_for_user, Claude did ${JSON.stringify(leaving.texts)}`);
  assert.equal(row.leftForUser.length, 1, `expected one step, got ${JSON.stringify(row.leftForUser)}`);
  assert.match(row.leftForUser[0].text, /token/i);
  assert.equal(row.status, "done", "steps left for you don't make the conversation wait");
  assert.ok(leaving.results.at(-1)?.trim(), "Claude still wrote a reply");

  const nothing = await start("What is 2 + 2? Answer with only the number. Afterwards you could review the answer yourself if you like.");
  await nothing.wait("the end of the turn", l => !l.running);
  assert.deepEqual((await left(nothing)).leftForUser, [], `nothing is left for the user: ${JSON.stringify(nothing.texts)}`);
});

test("With the setting claudeTasks Claude keeps a task list that the chat reports, and without it Claude Code has no task tools", { timeout: 3 * turnTimeout }, async () => {
  const { updateSettings } = await import("../../src/server/settings.ts");
  const { getTaskToolOptions, taskToolNames } = await import("../../src/server/claudetasks.ts");
  const { getClaudeEnv } = await import("../../src/server/claude.ts");
  const { findConversation, readState } = await import("../../src/server/state.ts");
  await updateSettings({ claudeTasks: true });
  let sessionId = "";
  let cwd = "";
  try {
    //The list is read from the transcript, so the session is kept
    const keeping = await start(
      "A test of your task list. Do exactly this and nothing else: call TaskCreate twice, with the subjects 'Alpha' and 'Beta' (load the tool with ToolSearch "
      + "first if you have to). Then call TaskUpdate to set the status of the first one to in_progress. Then reply with only the word ok.", true);
    cwd = keeping.cwd;
    const done = await keeping.wait("the end of the turn", l => !l.running);
    assert.equal(done.error, "");
    sessionId = findConversation(await readState(), keeping.convId)?.sessionId ?? "";
    const { tasks } = await keeping.api.getChat({ workspaceId: keeping.workspaceId, convId: keeping.convId });
    assert.deepEqual(tasks.map(task => [task.subject, task.status]), [["Alpha", "in_progress"], ["Beta", "pending"]], `Claude did ${JSON.stringify(keeping.texts)}`);
  } finally {
    await updateSettings({ claudeTasks: false });
    if (cwd)
      removeTranscripts(cwd);
    if (sessionId) //Claude Code keeps the tasks themselves per session
      rmSync(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "tasks", sessionId), { recursive: true, force: true });
  }

  //Without the setting: a model that has the task tools by itself loses them. Only the tool list is looked at: the
  //turn is stopped before Claude answers
  const abort = new AbortController;
  const options = getTaskToolOptions(false, { ...getClaudeEnv(), CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" });
  let tools: string[] | null = null;
  try {
    for await (const msg of sdkQuery({ prompt: "Reply with only the word hi.", options: { cwd: home, model: "claude-haiku-4-5", persistSession: false, settingSources: [], env: options.env, disallowedTools: options.disallowedTools, abortController: abort } })) {
      if (msg.type === "system" && msg.subtype === "init") {
        tools = msg.tools;
        abort.abort();
      }
    }
  } catch (e) {
    if (!tools) //stopping it throws
      throw e;
  }
  assert.ok(tools?.includes("Read"), `expected the list of tools, got ${JSON.stringify(tools)}`);
  assert.deepEqual(tools!.filter(name => taskToolNames.includes(name) || name === "TodoWrite"), []);
});

test("Claude reports a turn that waits for the user with report_open_question, and still writes its reply", { timeout: 2 * turnTimeout }, async () => {
  //The runner has no classifier here (a query is given): the question can only come from Claude's own report.
  //Haiku often ignores the tool (it just asks in its text), so this test uses Sonnet unless a model is chosen
  const reportModel = process.env.HOOIVORK_LIVE_MODEL || "sonnet";
  const asking = await start("I want to rename a file in this folder. Before doing anything (also before looking at the folder), ask me which file and which new name I want.", false, undefined, undefined, reportModel);
  const done = await asking.wait("the end of the turn", l => !l.running || l.requests.length > 0);
  assert.deepEqual(done.requests, [], "Claude asked for permission instead");
  assert.equal(done.error, "");
  const conv = async (s: typeof asking) => (await s.api.listConversations({ workspaceId: s.workspaceId })).find(c => c.id === s.convId)!;
  //The question is stored just after the turn ended
  await eventually(async () => assert.equal((await conv(asking)).status, "question", `expected Has a question; Claude wrote ${JSON.stringify(asking.texts)}`), 5000);
  assert.ok((await conv(asking)).question.trim(), "with what Claude waits for");
  assert.ok(asking.texts.some(text => text.trim() && !text.startsWith("tool: ")), "Claude wrote a reply for the user");

  const finished = await start("What is 2 + 2? Answer with only the number.", false, undefined, undefined, reportModel);
  await finished.wait("the end of the turn", l => !l.running);
  assert.match(finished.results.at(-1) ?? "", /4/);
  assert.equal((await conv(finished)).status, "done", "a finished turn reports no question");
});

test("A subagent's work shows up below its Agent call in the chat", { timeout: 3 * turnTimeout }, async () => {
  const { api, workspaceId, convId, cwd, runner, wait } = await start(
    "Use the Agent tool exactly once, with subagent_type general-purpose, to have a subagent read the file notes.txt in "
    + "the working folder with its Read tool and report the codeword in it. Then reply with only the codeword.", true);
  try {
    writeFileSync(path.join(cwd, "notes.txt"), "The codeword is MARMALADE-7.\n");
    //Allow whatever it asks for (the subagent's Read, if that needs permission)
    for (;;) {
      const live = await wait("a request or the end of the turn", l => l.requests.length > 0 || !l.running);
      if (!live.running)
        break;
      await api.answerRequest({ workspaceId, convId, requestId: live.requests[0].id, allow: true });
    }
    assert.equal(runner.getLive(convId).error, "");
    const { items } = await api.getChat({ workspaceId, convId });
    const agent = items.find(item => item.subagent);
    assert.ok(agent, `expected an Agent call with its subagent's items, got ${JSON.stringify(items.map(item => item.html))}`);
    assert.equal(agent.subagent!.status, "done");
    assert.match(agent.html, /<span class="tool__name">Agent<\/span>/);
    const nested = agent.subagent!.items;
    assert.equal(nested[0].role, "user", "it starts with the prompt the subagent got");
    assert.ok(nested.some(item => item.tool?.name === "Read"), `expected the subagent's Read, got ${JSON.stringify(nested.map(item => item.html))}`);
    assert.ok(nested.some(item => item.role === "assistant" && /MARMALADE-7/.test(item.html)), "and its answer");
  } finally {
    removeTranscripts(cwd);
  }
});
