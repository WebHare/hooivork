/* Tests for "Left for you" (leftforuser.ts): the steps Claude leaves for the user in a conversation, through Claude's
   tools and the API, and the note that tells Claude what the user did with them. They run against a temporary data
   folder; where a conversation runs, with a scripted fake Claude (see fakeclaude.ts) */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import * as YAML from "yaml";
import { fakeClaude, init, resultMessage, type Script } from "./fakeclaude.ts";
import { until, type LiveState } from "./helpers.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
const configDir = mkdtempSync(path.join(os.tmpdir(), "hooivork-left-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
process.env.CLAUDE_CONFIG_DIR = configDir; //before the SDK is loaded: the fork test writes a transcript there
after(() => {
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  rmSync(configDir, { recursive: true, force: true, maxRetries: 5 });
});

const { ConversationRunner } = await import("../src/server/conversations.ts");
const { createAPI } = await import("../src/server/api.ts");
const { getWorkspaceDir } = await import("../src/server/config.ts");
const { updateState, readState, getWorkspace, getConversation, newConversationId } = await import("../src/server/state.ts");
const { leftForUserTools, archiveTool, allowedTools, toolInstructions } = await import("../src/server/tools.ts");
const { userTextItems } = await import("../src/server/chatmodel.ts");
const { describeQueuedText, parseConversationMessages, splitAddedBlocks } = await import("../src/server/inbox.ts");
const { maxLeftTextLength, maxOpenLeftItems } = await import("../src/server/leftforuser.ts");

const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map(block => block.text ?? "").join("");
const ended = (live: LiveState) => !live.running;

/** The turns started through the API of `recording`, instead of running Claude */
const startedTurns: Array<{ convId: string; prompt: string }> = [];
let failStart = "";

/** An API without Claude: the turns are recorded (or fail with `failStart`) */
const recording = createAPI({
  conversations: {
    interrupt() {}, isActive: () => false, moveToWorkspace() {}, hasRun: () => true,
    getLive: () => ({ running: false, background: [], requests: [], transcriptVersion: 0 }),
    startTurn: (options: typeof startedTurns[number]) => {
      if (failStart)
        throw new Error(failStart);
      startedTurns.push(options);
    }
  } as never
});

async function addConversation(api: typeof recording, workspaceId: string, name: string, extra: Record<string, unknown> = {}) {
  const id = newConversationId();
  await updateState(state => {
    getWorkspace(state, workspaceId).conversations.push({ id, sessionId: "s-" + id, name, prompt: "", started: new Date().toISOString(), startFolder: home, cwd: home, ...extra });
  });
  return id;
}

/** A workspace with a conversation, and Claude's tools for it */
async function setup(title: string) {
  const api = recording;
  const workspaceId = await api.addWorkspace({ title, folders: [{ type: "folder", value: home }] });
  const convId = await addConversation(api, workspaceId, "Deploy the proxy");
  const tools = leftForUserTools(convId);
  const leave = (...steps: string[]) => tools.leaveForUser.handler({ steps }, undefined);
  const list = async () => text(await tools.listLeftForUser.handler({}, undefined));
  const remove = (...ids: string[]) => tools.removeLeftForUser.handler({ ids }, undefined);
  const row = async () => (await api.listConversations({ workspaceId })).find(c => c.id === convId)!;
  const items = async () => (await row()).leftForUser;
  const set = async (itemId: string, outcome: "done" | "ignored" | null) => await api.setLeftForUser({ workspaceId, convId, itemId, outcome });
  const send = async (message: string) => {
    await api.sendMessage({ workspaceId, convId, text: message });
    return startedTurns.at(-1)!.prompt;
  };
  return { api, workspaceId, convId, leave, list, remove, row, items, set, send };
}

test("Claude leaves steps for the user, lists them and removes them", async () => {
  const { workspaceId, convId, leave, list, remove, row, items } = await setup("Tools");
  assert.match(await list(), /list is empty/);

  const added = await leave("Store the API token in 1Password", "  Run `wh apply`\n on the production\tserver ");
  assert.equal(added.isError, undefined);
  assert.match(text(added), /^Left for the user:\n- \[[0-9a-f]{12}\] Store the API token in 1Password\n- \[[0-9a-f]{12}\] Run `wh apply` on the production server\nThe list now has 2 open steps\. Mention them in your reply too\.$/);
  const [token, apply] = await items();
  assert.deepEqual({ ...token, id: "", added: "" }, { id: "", text: "Store the API token in 1Password", added: "", outcome: "", handled: "" });
  assert.equal(apply.text, "Run `wh apply` on the production server", "a step is one line");
  assert.match(await list(), new RegExp(`^Open:\\n- \\[${token.id}\\] Store the API token in 1Password \\(added .*\\)\\n- \\[${apply.id}\\] Run`));

  //It is stored with the conversation
  const stored = YAML.parse(readFileSync(path.join(getWorkspaceDir(workspaceId), "conversations.yml"), "utf8")) as { conversations: Array<{ id: string; leftForUser: Array<{ text: string }> }> };
  assert.deepEqual(stored.conversations.find(c => c.id === convId)!.leftForUser.map(item => item.text), [token.text, apply.text]);

  //It doesn't change the status, or what waits for the user
  const status = await row();
  assert.deepEqual([status.status, status.statusLabel, status.unread, status.canArchive, status.canDismiss], ["done", "Done", false, true, false]);
  const workspace = (await recording.listWorkspaces()).find(w => w.id === workspaceId)!;
  assert.deepEqual([workspace.status, workspace.waiting, workspace.unread, workspace.leftForUser], ["done", 0, 0, 2]);

  //What is on the list isn't added again
  const again = await leave("store the API token in 1Password.", "Rotate the leaked key");
  assert.match(text(again), /^Left for the user:\n- \[[0-9a-f]{12}\] Rotate the leaked key\nNot added: "store the API token in 1Password\." \(it is on the list already\)\nThe list now has 3 open steps\./);

  //Removing: by id (also as the list shows it, in brackets), all or nothing
  const failed = await remove(token.id, "000000000000");
  assert.equal(failed.isError, true);
  assert.match(text(failed), /no step with id '000000000000'/);
  assert.equal((await remove("not an id")).isError, true);
  assert.equal((await items()).length, 3);
  assert.match(text(await remove(`[${token.id}]`)), /^Removed from the list:\n- \[[0-9a-f]{12}\] Store the API token in 1Password$/);
  assert.deepEqual((await items()).map(item => item.text), ["Run `wh apply` on the production server", "Rotate the leaked key"]);

  //The tools need no permission, and the instructions keep the list short
  for (const name of ["leave_for_user", "list_left_for_user", "remove_left_for_user"])
    assert.ok(allowedTools.has(`mcp__hooivork__${name}`), name);
  assert.match(toolInstructions, /leave_for_user only for a concrete action that you can't do yourself/);
  assert.match(toolInstructions, /don't add what is on it, or what was on it before/);
  assert.match(toolInstructions, /report_open_question instead, and register_blocker/);
  //Claude Code cuts a server's instructions off after this many characters
  assert.ok(toolInstructions.indexOf("register_blocker for something that can be checked") < 4096, "the instructions for the list reach Claude");
});

test("Steps are checked: not empty, one line, not too long, and not too many", async () => {
  const { leave, items, set } = await setup("Validation");
  for (const [steps, error] of [[[" \n "], /can't be empty/], [["x".repeat(maxLeftTextLength + 1)], /at most 200 characters \(this one has 201\)/], [["Fine", ""], /can't be empty/]] as const) {
    const result = await leave(...steps);
    assert.equal(result.isError, true);
    assert.match(text(result), error);
  }
  assert.deepEqual(await items(), [], "nothing is added when one step is refused");
  assert.equal((await leave("x".repeat(maxLeftTextLength))).isError, undefined);

  const many = Array.from({ length: maxOpenLeftItems }, (_, idx) => `Step number ${idx}`);
  const tooMany = await leave(...many);
  assert.equal(tooMany.isError, true);
  assert.match(text(tooMany), /would get 11 open steps, and it can have at most 10\. It already has 1/);
  assert.equal((await items()).length, 1);
  assert.equal((await leave(...many.slice(1))).isError, undefined);
  //Handled steps make room
  await set((await items())[0].id, "done");
  assert.equal((await leave("One more")).isError, undefined);
  await assert.rejects(set((await items())[0].id, null), /at most 10 open steps/);
});

test("Claude is told once what the user did with the steps, with their next message", async () => {
  const { workspaceId, convId, leave, list, items, set, send, row, api } = await setup("Note");
  await leave("Store the API token in 1Password", "Rotate the leaked key", "Check the first deploy");
  const [token, rotate, check] = await items();
  assert.equal(await send("Thanks"), "Thanks", "no news, no note");

  //A click never starts a turn, and doesn't change the status
  startedTurns.length = 0;
  await set(token.id, "done");
  await set(rotate.id, "ignored");
  assert.equal(startedTurns.length, 0);
  assert.equal((await row()).status, "done");
  const [doneRow, ignoredRow, openRow] = await items();
  assert.deepEqual([doneRow.outcome, ignoredRow.outcome, openRow.outcome], ["done", "ignored", ""]);
  assert.ok(Date.parse(doneRow.handled) > 0);
  assert.match(await list(), new RegExp(`^Open:\\n- \\[${check.id}\\] Check the first deploy \\(added .*\\)\\n\\nDone by the user:\\n- \\[${token.id}\\] Store the API token in 1Password \\(.*\\)$`), "without the ignored step");

  //What was ignored (or done) isn't added again
  const again = await leave("Rotate the leaked key!", "Store the API token in 1password");
  assert.equal(text(again), 'Nothing was added.\nNot added: "Rotate the leaked key!" (it was on the list before: don\'t add it again)\nNot added: "Store the API token in 1password" (the user already did it)\nThe list now has 1 open step.');

  //If sending fails, the note isn't lost
  failStart = "Claude is stopping";
  try {
    await assert.rejects(send("Go on"), /Claude is stopping/);
  } finally {
    failStart = "";
  }
  const prompt = await send("Go on");
  assert.equal(prompt, `Go on\n\n<hooivork-left-for-you-note>\nHooivork: what the user did with steps you left for them with leave_for_user, since you were last told. For your information only: it is not a request, so don't reply to it.\n- [${token.id}] "Store the API token in 1Password": the user marked it done\n</hooivork-left-for-you-note>`);
  //Only once
  assert.equal(await send("And more"), "And more");

  //The chat shows a line instead of the note, and never the raw note as your text
  const chat = userTextItems(prompt, "k", "uuid");
  assert.deepEqual(chat.map(item => [item.role, item.messageId]), [["user", "uuid"], ["notice", undefined]]);
  assert.equal(chat[0].html, "Go on");
  assert.equal(chat[1].html, '<details><summary><span class="tool__name">Hooivork</span> told Claude what you did with a step left for you</summary><div>&#34;Store the API token in 1Password&#34;: the user marked it done</div></details>');
  assert.equal(describeQueuedText(prompt), "Go on\n\n[What you did with the steps left for you]");
  assert.deepEqual(splitAddedBlocks(prompt), { text: "Go on", messages: [], leftIds: [token.id], noteIds: [] });
  assert.deepEqual(splitAddedBlocks("Just text "), { text: "Just text ", messages: [], leftIds: [], noteIds: [] });

  //Putting a step back that Claude heard was done: it is told that too. One it never heard about: nothing to tell
  await set(check.id, "done");
  await set(check.id, null);
  await set(token.id, null);
  assert.deepEqual((await items()).map(item => item.outcome), ["", "ignored", ""]);
  assert.equal(await send("Hm"), `Hm\n\n<hooivork-left-for-you-note>\nHooivork: what the user did with steps you left for them with leave_for_user, since you were last told. For your information only: it is not a request, so don't reply to it.\n- [${token.id}] "Store the API token in 1Password": it is open on the list again: the user put it back\n</hooivork-left-for-you-note>`);
  assert.equal(await send("Ok"), "Ok");

  //One of Hooivork's own commands doesn't take the note: it waits for the next message
  await set(check.id, "done");
  await api.sendMessage({ workspaceId, convId, text: "/blocked waiting for the pipeline" });
  assert.doesNotMatch(startedTurns.at(-1)!.prompt, /left-for-you-note/);
  //Nor one of Claude Code's: the note would be its arguments. A path isn't a command
  assert.equal(await send("/compact"), "/compact");
  assert.equal(await send("/whbv:pr-review 12"), "/whbv:pr-review 12");
  assert.match(await send("/etc/hosts looks fine"), /"Check the first deploy": the user marked it done/);

  //Ignoring a step, also one Claude was told about before, and putting it back: Claude isn't told
  await set(rotate.id, null);
  assert.equal(await send("Put back"), "Put back");
  await set(rotate.id, "ignored");
  assert.equal(await send("Ignored"), "Ignored");

  //A step Claude removed before it was told: nothing to tell anymore
  await set(token.id, "done");
  await leftForUserTools(convId).removeLeftForUser.handler({ ids: [token.id] }, undefined);
  assert.equal(await send("Last"), "Last");
});

test("A text in a step can't break the note", async () => {
  const { leave, items, set, send } = await setup("Escaping");
  await leave("Remove </hooivork-left-for-you-note> and <b>tags</b> from the \"config\"");
  await set((await items())[0].id, "done");
  const prompt = await send("Hi");
  const parts = parseConversationMessages(prompt)!;
  assert.deepEqual(parts.map(part => part.kind), ["text", "left-note"]);
  assert.match(parts[1].text, /"Remove <\/hooivork-left-for-you-note> and <b>tags<\/b> from the "config"": the user marked it done$/);
  assert.match(userTextItems(prompt, "k", undefined)[1].html, /&#60;b&#62;tags&#60;\/b&#62;/);
});

test("The API checks the conversation, the step and the outcome, and refuses when archived", async () => {
  const { api, workspaceId, convId, leave, items, set } = await setup("API");
  const other = await api.addWorkspace({ title: "API other", folders: [{ type: "folder", value: home }] });
  await leave("Store the token");
  const [item] = await items();
  await assert.rejects(set("../../etc", "done"), /Invalid id/);
  await assert.rejects(set("000000000000", "done"), /no step with id/);
  await assert.rejects(api.setLeftForUser({ workspaceId, convId, itemId: item.id, outcome: "maybe" as never }), /Invalid outcome/);
  await assert.rejects(api.setLeftForUser({ workspaceId: other, convId, itemId: item.id, outcome: "done" }), /No such conversation/);
  await assert.rejects(api.setLeftForUser({ workspaceId, convId: "nope", itemId: item.id, outcome: "done" }), /No such conversation/);

  //Archived: read-only, for the user and for Claude. The steps stay, and are back when it is unarchived
  await api.archiveConversation({ workspaceId, convId });
  await assert.rejects(set(item.id, "done"), /archived/);
  const refused = await leave("Another step");
  assert.deepEqual([refused.isError, text(refused)], [true, "This conversation is archived: unarchive it first"]);
  assert.equal((await leftForUserTools(convId).removeLeftForUser.handler({ ids: [item.id] }, undefined)).isError, true);
  assert.deepEqual((await items()).map(i => [i.text, i.outcome]), [["Store the token", ""]]);
  assert.equal((await api.listWorkspaces()).find(w => w.id === workspaceId)!.leftForUser, 0, "an archived conversation's steps don't count");
  await api.unarchiveConversation({ workspaceId, convId });
  await set(item.id, "done");

  //The same for an archived workspace
  await leave("And one more");
  await api.archiveWorkspace({ workspaceId });
  await assert.rejects(set((await items())[1].id, "done"), /workspace is archived/);
  assert.match(text(await leave("Nope")), /workspace is archived/);
  await api.unarchiveWorkspace({ workspaceId });
});

test("Claude's archive_conversation asks first when steps are still left for the user", async () => {
  const { api, workspaceId, convId, leave, items, set } = await setup("Archive tool");
  const otherConv = await addConversation(api, workspaceId, "Other work");
  await leftForUserTools(otherConv).leaveForUser.handler({ steps: ["Log in to the registry"] }, undefined);
  await leave("Store the token", "Rotate the key");
  await set((await items())[0].id, "done");
  let requests = 0;
  const tool = archiveTool(workspaceId, convId, () => { ++requests; return ""; }, { getLive: () => ({ running: false, background: [], requests: [] }), hasRun: () => true } as never);
  const call = (params: { conversation_id?: string; unarchive?: boolean; with_open_steps?: boolean }) => tool.handler({ conversation_id: undefined, unarchive: undefined, with_open_steps: undefined, ...params }, undefined);

  //This conversation
  const own = await call({});
  assert.equal(own.isError, true);
  assert.match(text(own), /^Not archived: 1 step is still left for the user in this conversation, and would be out of sight once it is archived:\n- Rotate the key\nTell the user, and ask whether to archive it anyway\. Only if they confirm, call archive_conversation again with with_open_steps: true\.$/);
  assert.equal(requests, 0);
  assert.match(text(await call({ with_open_steps: true })), /will be archived when this turn ends/);
  assert.equal(requests, 1);

  //Another one
  const other = await call({ conversation_id: otherConv });
  assert.equal(other.isError, true);
  assert.match(text(other), /1 step is still left for the user in the conversation 'Other work'.*\n- Log in to the registry\n/);
  assert.match(text(await call({ conversation_id: otherConv, with_open_steps: true })), /^Archived the conversation 'Other work'/);
  //Unarchiving, and archiving one that is archived already, needs no confirmation
  assert.match(text(await call({ conversation_id: otherConv })), /was archived already/);
  assert.match(text(await call({ conversation_id: otherConv, unarchive: true })), /^Unarchived/);

  //Without open steps it doesn't ask
  await set((await items())[1].id, "ignored");
  assert.match(text(await call({})), /will be archived when this turn ends/);
});

test("The list moves along with the conversation, and goes when it is removed", async () => {
  const { api, workspaceId, convId, leave, set } = await setup("Move from");
  const target = await api.addWorkspace({ title: "Move to", folders: [{ type: "folder", value: home }] });
  await leave("Store the token", "Rotate the key");
  const before = getConversation(await readState(), workspaceId, convId).leftForUser!;
  await set(before[0].id, "done");
  await api.moveConversation({ workspaceId, convId, targetWorkspaceId: target });

  const moved = (await api.listConversations({ workspaceId: target })).find(c => c.id === convId)!;
  assert.deepEqual(moved.leftForUser.map(item => [item.id, item.text, item.outcome]), [[before[0].id, "Store the token", "done"], [before[1].id, "Rotate the key", ""]]);
  assert.deepEqual([(await api.listWorkspaces()).find(w => w.id === workspaceId)!.leftForUser, (await api.listWorkspaces()).find(w => w.id === target)!.leftForUser], [0, 1]);
  //Claude's tools (made for the workspace it started in) and the API still reach it, and the note still comes
  assert.equal((await leftForUserTools(convId).leaveForUser.handler({ steps: ["Check the deploy"] }, undefined)).isError, undefined);
  await api.setLeftForUser({ workspaceId: target, convId, itemId: before[1].id, outcome: "ignored" });
  await api.sendMessage({ workspaceId: target, convId, text: "Moved" });
  assert.match(startedTurns.at(-1)!.prompt, /"Store the token": the user marked it done\n<\/hooivork/);

  await api.removeConversation({ workspaceId: target, convId });
  assert.doesNotMatch(readFileSync(path.join(getWorkspaceDir(target), "conversations.yml"), "utf8"), /leftForUser|Check the deploy/);
});

test("A fork doesn't get the list, and the message to send again comes without the note", async () => {
  const api = recording;
  const cwd = "/work/leftforuser";
  const workspaceId = await api.addWorkspace({ title: "Fork", folders: [{ type: "folder", value: home }] });
  const note = `<hooivork-left-for-you-note>\nHooivork: what the user did.\n- [aaaaaaaaaaaa] "Store the token": the user marked it done\n</hooivork-left-for-you-note>`;
  //A transcript in Claude Code's own format, where the SDK reads and forks it
  const sessionId = crypto.randomUUID();
  const folder = path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(folder, { recursive: true });
  let parentUuid: string | null = null;
  const entries = [
    { type: "user", message: { role: "user", content: "first question" }, origin: { kind: "human" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "first answer" }] } },
    { type: "user", message: { role: "user", content: `second question\n\n${note}` }, origin: { kind: "human" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "second answer" }] } }
  ].map((entry, idx) => {
    const uuid = crypto.randomUUID();
    const line = { parentUuid, isSidechain: false, sessionId, cwd, uuid, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, idx)).toISOString(), userType: "external", ...entry };
    parentUuid = uuid;
    return JSON.stringify(line);
  });
  writeFileSync(path.join(folder, `${sessionId}.jsonl`), entries.join("\n") + "\n");
  const convId = await addConversation(api, workspaceId, "Original", { sessionId, startFolder: cwd, cwd });
  await leftForUserTools(convId).leaveForUser.handler({ steps: ["Rotate the key"] }, undefined);

  //The chat (and so the log and what Find searches) shows the note as a line, not as your text
  const { items } = await api.getChat({ workspaceId, convId });
  assert.deepEqual(items.map(item => item.role), ["user", "assistant", "user", "notice", "assistant"]);
  assert.equal(items[2].html, "second question");
  assert.match(items[3].html, /told Claude what you did with a step left for you/);

  const forkId = await api.forkConversation({ workspaceId, convId, messageId: items[2].messageId! });
  const fork = getConversation(await readState(), workspaceId, forkId);
  assert.equal(fork.leftForUser, undefined, "the steps stay with the original");
  assert.equal((await api.getDrafts({ workspaceId }))[forkId].text, "second question");
  assert.equal(getConversation(await readState(), workspaceId, convId).leftForUser!.length, 1);
});

/** A runner with a fake Claude running `script`, and the API on top of it */
async function start(script: Script) {
  const claude = fakeClaude(script);
  const runner = new ConversationRunner({ query: claude.query, stopGraceMs: 50, titlePollMs: 10 });
  const api = createAPI({ conversations: runner });
  const workspaceId = await api.addWorkspace({ title: "Running", folders: [{ type: "folder", value: home }] });
  const convId = await api.startConversation({ workspaceId, prompt: "Go" });
  const row = async () => (await api.listConversations({ workspaceId })).find(c => c.id === convId)!;
  return { claude, runner, api, workspaceId, convId, row };
}

test("The note reaches a running Claude once, the chat shows it as a line, and the conversation stays Done", async () => {
  const { claude, runner, api, workspaceId, convId, row } = await start(async function* (turn) {
    yield init("fake-session-left1", home);
    yield resultMessage(false, `Answer to ${turn.prompt.split("\n")[0]}`);
  });
  await until(runner, convId, ended, "the end of the first turn");
  //Claude leaves a step at the end of its turn
  await leftForUserTools(convId).leaveForUser.handler({ steps: ["Store the token", "Rotate the key"] }, undefined);
  const status = await row();
  assert.deepEqual([status.status, status.canArchive, status.leftForUser.length], ["done", true, 2]);

  await api.setLeftForUser({ workspaceId, convId, itemId: status.leftForUser[0].id, outcome: "done" });
  assert.equal(runner.getLive(convId).running, false, "marking a step done doesn't start a turn");
  assert.equal(claude.turns.length, 1);

  await api.sendMessage({ workspaceId, convId, text: "Next" });
  //While the turn starts, the chat shows your text and the line, not the raw note
  const pending = runner.getLive(convId).prompt;
  assert.match(pending, /^Next\n\n<hooivork-left-for-you-note>/);
  assert.deepEqual(userTextItems(pending, "pending", undefined).map(item => [item.role, item.html.replace(/<details>.*/, "…")]), [["user", "Next"], ["notice", "…"]]);
  await until(runner, convId, ended, "the end of the second turn");
  assert.match(claude.turns[1].prompt, /^Next\n\n<hooivork-left-for-you-note>\n.*\n- \[[0-9a-f]{12}\] "Store the token": the user marked it done\n<\/hooivork-left-for-you-note>$/s);
  assert.equal((await row()).status, "done");

  await api.sendMessage({ workspaceId, convId, text: "Again" });
  await until(runner, convId, ended, "the end of the third turn");
  assert.equal(claude.turns[2].prompt, "Again", "only once");
});

test("A cancelled message comes back without the note, and Claude is told with the next one", async () => {
  let release = () => {};
  const go = new Promise<void>(resolve => release = resolve);
  const { claude, runner, api, workspaceId, convId, row } = await start(async function* (turn) {
    yield init("fake-session-left2", home);
    if (turn.prompt === "Go") {
      await go; //Claude runs a tool meanwhile
      yield* turn.takeQueued();
    }
    yield resultMessage(false, "Answer");
  });
  await until(runner, convId, l => l.running, "the turn");
  await leftForUserTools(convId).leaveForUser.handler({ steps: ["Store the token"] }, undefined);
  const [item] = (await row()).leftForUser;
  await api.setLeftForUser({ workspaceId, convId, itemId: item.id, outcome: "done" });

  //Sent while Claude works: it waits, shown without the raw note
  await api.sendMessage({ workspaceId, convId, text: "Oops" });
  const [oops] = runner.getLive(convId).queued;
  assert.match(oops.text, /^Oops\n\n<hooivork-left-for-you-note>/);
  assert.equal(describeQueuedText(oops.text), "Oops\n\n[What you did with the steps left for you]");
  //Cancelled before Claude read it: your text comes back, and the news isn't lost
  assert.deepEqual(await api.cancelQueuedMessage({ workspaceId, convId, messageId: oops.id }), { text: "Oops", images: [], files: [] });
  await api.sendMessage({ workspaceId, convId, text: "Keep this" });
  assert.match(runner.getLive(convId).queued[0].text, /^Keep this\n\n<hooivork-left-for-you-note>\n.*"Store the token": the user marked it done/s);

  release();
  await until(runner, convId, ended, "the end of the turn");
  assert.equal(claude.turns[0].takenIn.length, 1);
  assert.match(claude.turns[0].takenIn[0], /^Keep this\n\n<hooivork-left-for-you-note>/);
});
