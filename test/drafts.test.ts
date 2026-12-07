/* Tests for the drafts in the message box, through the API. They run against a temporary data folder */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { createAPI } = await import("../src/server/api.ts");
const { getConversationFilesDir, getDraftFilesDir, getDraftsPath } = await import("../src/server/config.ts");
const { updateState, getTask, newConversationId } = await import("../src/server/state.ts");

/** The turns started through the API, instead of running Claude */
const startedTurns: Array<{ convId: string; prompt: string; images: Array<{ mimeType: string; data: string }>; additionalDirectories: string[] }> = [];

const api = createAPI({
  conversations: {
    interrupt() {}, isActive: () => false, moveToTask() {}, getLive: () => ({ running: false, background: [], requests: [] }), hasRun: () => false,
    startTurn: (options: typeof startedTurns[number]) => void startedTurns.push(options)
  } as never,
  terminals: { killTask() {} } as never
});

/** Add a Claude conversation to the task directly, without starting it */
async function addConversation(taskId: string) {
  const id = newConversationId();
  await updateState(state => {
    getTask(state, taskId).conversations.push({ id, sessionId: "", name: "Draft test", prompt: "", started: new Date().toISOString(), startFolder: home, cwd: home });
  });
  return id;
}

const newId = (n: number) => `new-${n.toString(16).padStart(12, "0")}`;
const draft = (text: string, selectionStart = text.length, selectionEnd = selectionStart) => ({ text, selectionStart, selectionEnd, selectionDirection: "none" as const });

test("drafts are kept per conversation and for new conversations", async () => {
  const taskId = await api.addTask({ title: "Drafts", folders: [{ type: "folder", value: home }] });
  const convId = await addConversation(taskId);
  assert.deepEqual(await api.getDrafts({ taskId }), {});

  const created = "2026-12-01T10:00:00.000Z";
  await api.saveDraft({ taskId, convId: newId(1), draft: { ...draft("A new one", 2, 5), number: 1, created } });
  await api.saveDraft({ taskId, convId, draft: { ...draft("For the conversation", 4, 0), selectionDirection: "backward" } });
  assert.deepEqual(await api.getDrafts({ taskId }), {
    [newId(1)]: { ...draft("A new one", 2, 5), number: 1, created },
    [convId]: { text: "For the conversation", selectionStart: 4, selectionEnd: 4, selectionDirection: "backward" } //end before start: clamped
  });
  assert.ok(existsSync(getDraftsPath(taskId)));

  //A second draft for a new conversation: one that asks for a number that is taken gets the lowest free one
  await api.saveDraft({ taskId, convId: newId(2), draft: { ...draft("Another"), number: 1 } });
  const second = (await api.getDrafts({ taskId }))[newId(2)];
  assert.equal(second.number, 2);
  assert.ok(second.created);
  //Its number and creation time stay what they are
  await api.saveDraft({ taskId, convId: newId(2), draft: { ...draft("Another one"), number: 7, created } });
  assert.deepEqual((await api.getDrafts({ taskId }))[newId(2)], { ...draft("Another one"), number: 2, created: second.created });

  //An empty text removes it, the file goes when the last one does
  await api.saveDraft({ taskId, convId: newId(1), draft: draft("") });
  await api.saveDraft({ taskId, convId: newId(2), draft: null });
  await api.saveDraft({ taskId, convId, draft: null });
  assert.deepEqual(await api.getDrafts({ taskId }), {});
  assert.ok(!existsSync(getDraftsPath(taskId)));
});

test("saves arriving in quick succession keep the last one", async () => {
  const taskId = await api.addTask({ title: "Quick", folders: [{ type: "folder", value: home }] });
  await Promise.all(["a", "ab", "abc"].map(text => api.saveDraft({ taskId, convId: newId(1), draft: draft(text) })));
  assert.equal((await api.getDrafts({ taskId }))[newId(1)].text, "abc");
});

test("the single draft for a new conversation of older versions becomes a numbered one", async () => {
  const taskId = await api.addTask({ title: "Legacy", folders: [{ type: "folder", value: home }] });
  mkdirSync(path.dirname(getDraftsPath(taskId)), { recursive: true });
  writeFileSync(getDraftsPath(taskId), JSON.stringify({ "": draft("From before") }));
  const expected = { [newId(0)]: { ...draft("From before"), number: 1, created: new Date(0).toISOString() } };
  assert.deepEqual(await api.getDrafts({ taskId }), expected);
  assert.deepEqual(await api.getDrafts({ taskId }), expected, "the same id every time it is read");
  await api.saveDraft({ taskId, convId: newId(0), draft: draft("Changed") });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(getDraftsPath(taskId), "utf8"))), [newId(0)]);
});

test("a draft moves and goes with its conversation, and needs an existing one", async () => {
  const taskId = await api.addTask({ title: "From", folders: [{ type: "folder", value: home }] });
  const targetTaskId = await api.addTask({ title: "To", folders: [{ type: "folder", value: home }] });
  const convId = await addConversation(taskId);
  await api.saveDraft({ taskId, convId, draft: draft("Moving along") });

  await api.moveConversation({ taskId, convId, targetTaskId });
  assert.deepEqual(await api.getDrafts({ taskId }), {});
  assert.equal((await api.getDrafts({ taskId: targetTaskId }))[convId].text, "Moving along");

  //A late save for the old place is refused instead of leaving a draft behind
  await assert.rejects(api.saveDraft({ taskId, convId, draft: draft("Late") }), /No such conversation/);

  await api.removeConversation({ taskId: targetTaskId, convId });
  assert.deepEqual(await api.getDrafts({ taskId: targetTaskId }), {});

  await assert.rejects(api.saveDraft({ taskId: targetTaskId, convId: "../x", draft: draft("x") }), /Invalid conversation id/);
  await assert.rejects(api.saveDraft({ taskId: targetTaskId, convId: "", draft: draft("x") }), /Invalid conversation id/);
  await assert.rejects(api.saveDraft({ taskId: targetTaskId, convId: "new-../x", draft: draft("x") }), /Invalid conversation id/);
  await assert.rejects(api.getDrafts({ taskId: "nope" }), /No such workspace/);
  await assert.rejects(api.saveDraft({ taskId: targetTaskId, convId: newId(1), draft: { text: 5 } as never }), /needs a text/);
});

test("drafts for new conversations show in the task's status, below what waits for you", async () => {
  const { draftEvents } = await import("../src/server/drafts.ts");
  const taskId = await api.addTask({ title: "Draft status", folders: [{ type: "folder", value: home }] });
  const statusOf = async () => (await api.listTasks()).find(t => t.id === taskId)!;
  assert.equal((await statusOf()).status, "");

  const changes: string[] = [];
  const listener = (id: string) => changes.push(id);
  draftEvents.on("changed", listener);
  try {
    await api.saveDraft({ taskId, convId: newId(1), draft: draft("Half a") });
    await api.saveDraft({ taskId, convId: newId(1), draft: draft("Half a prompt") }); //still there: no change
    assert.deepEqual(changes, [taskId]);
    await api.saveDraft({ taskId, convId: newId(2), draft: draft("Another") });
    await api.saveDraft({ taskId, convId: newId(2), draft: null });
    assert.deepEqual(changes, [taskId, taskId, taskId]);
    assert.deepEqual([(await statusOf()).status, (await statusOf()).statusLabel, (await statusOf()).waiting], ["draft", "Draft", 0]);

    //A conversation that waits for you comes first
    const convId = await addConversation(taskId);
    await updateState(state => {
      getTask(state, taskId).conversations.find(c => c.id === convId)!.question = "Which one?";
    });
    assert.equal((await statusOf()).status, "question");
    await updateState(state => {
      delete getTask(state, taskId).conversations.find(c => c.id === convId)!.question;
    });
    assert.equal((await statusOf()).status, "draft"); //above "new"

    await api.saveDraft({ taskId, convId: newId(1), draft: null });
    assert.deepEqual(changes, [taskId, taskId, taskId, taskId]);
    assert.equal((await statusOf()).status, "new");
  } finally {
    draftEvents.off("changed", listener);
  }
});

test("a conversation with a message started in its draft is a Draft until the message box is cleared", async () => {
  const { draftEvents } = await import("../src/server/drafts.ts");
  const taskId = await api.addTask({ title: "Conversation draft status", folders: [{ type: "folder", value: home }] });
  const convId = await addConversation(taskId);
  await updateState(state => {
    getTask(state, taskId).conversations.find(c => c.id === convId)!.sessionId = "session";
  });
  const taskStatus = async () => (await api.listTasks()).find(t => t.id === taskId)!;
  const convStatus = async () => (await api.listConversations({ taskId })).find(c => c.id === convId)!;
  assert.equal((await convStatus()).status, "done");

  const changes: string[] = [];
  const listener = (id: string) => changes.push(id);
  draftEvents.on("changed", listener);
  try {
    await api.saveDraft({ taskId, convId, draft: draft("  ") }); //only whitespace doesn't count
    assert.equal((await convStatus()).status, "done");
    assert.deepEqual(changes, []);

    await api.saveDraft({ taskId, convId, draft: draft("Half a") });
    await api.saveDraft({ taskId, convId, draft: draft("Half a prompt") }); //still text: no change
    assert.deepEqual(changes, [taskId]);
    const row = await convStatus();
    assert.deepEqual([row.status, row.statusLabel, row.canArchive], ["draft", "Draft", true]); //archiving goes by Done
    assert.deepEqual([(await taskStatus()).status, (await taskStatus()).waiting], ["draft", 0]);

    //Dismissed too
    await updateState(state => {
      getTask(state, taskId).conversations.find(c => c.id === convId)!.dismissed = true;
    });
    assert.equal((await convStatus()).status, "draft");

    //What waits for you still comes first
    await updateState(state => {
      getTask(state, taskId).conversations.find(c => c.id === convId)!.question = "Which one?";
    });
    assert.equal((await convStatus()).status, "question");
    await updateState(state => {
      delete getTask(state, taskId).conversations.find(c => c.id === convId)!.question;
    });

    //Clearing the message box makes it Dismissed (or Done) again
    await api.saveDraft({ taskId, convId, draft: draft("") });
    assert.deepEqual(changes, [taskId, taskId]);
    assert.equal((await convStatus()).status, "dismissed");
    assert.equal((await taskStatus()).status, "done");
  } finally {
    draftEvents.off("changed", listener);
  }
});

test("Claude can list the workspaces and draft new conversations, but never replaces a draft", async () => {
  const { workspaceTools, allowedTools, toolInstructions } = await import("../src/server/tools.ts");
  const { draftEvents } = await import("../src/server/drafts.ts");
  const ownTaskId = await api.addTask({ title: "Claude's own", folders: [{ type: "folder", value: home }] });
  const targetTaskId = await api.addTask({ title: "Target", folders: [{ type: "folder", value: home }] });
  const { listWorkspaces, draftNewConversation } = workspaceTools(ownTaskId);
  const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map(block => block.text ?? "").join("");

  const listed = text(await listWorkspaces.handler({}, undefined));
  assert.match(listed, new RegExp(`- Claude's own \\(this conversation's workspace\\)\\n  id: ${ownTaskId}\\n  link: http://.*#!/workspace/${ownTaskId}\\n  folders: `));
  assert.match(listed, new RegExp(`- Target\\n  id: ${targetTaskId}\\n`));

  const pushed: unknown[] = [];
  const listener = (...args: unknown[]) => pushed.push(args);
  draftEvents.on("set", listener);
  try {
    //The user's own draft #1 is there already
    await api.saveDraft({ taskId: targetTaskId, convId: newId(1), draft: { ...draft("Mine"), number: 1 } });
    const result = await draftNewConversation.handler({ workspace_id: targetTaskId, prompt: "Fix the tests", attachments: undefined }, undefined);
    assert.equal(result.isError, undefined);
    assert.match(text(result), new RegExp(`Draft #2.*'Target' \\(http://.*#!/workspace/${targetTaskId}\\).*decides whether to send`));
    const drafts = await api.getDrafts({ taskId: targetTaskId });
    const [addedId, added] = Object.entries(drafts).find(([id]) => id !== newId(1))!;
    assert.match(addedId, /^new-[0-9a-f]{12}$/);
    assert.deepEqual(added, { text: "Fix the tests", selectionStart: 13, selectionEnd: 13, selectionDirection: "none", number: 2, created: added.created });
    assert.deepEqual(pushed, [[targetTaskId, addedId, added]]);
    assert.equal(drafts[newId(1)].text, "Mine", "what the user typed is never replaced");
    assert.equal((await api.listTasks()).find(t => t.id === targetTaskId)!.status, "draft");

    //Another one: draft #3
    assert.match(text(await draftNewConversation.handler({ workspace_id: targetTaskId, prompt: "Something else", attachments: undefined }, undefined)), /Draft #3/);
    assert.match(text(await listWorkspaces.handler({}, undefined)), /- Target\n.*\n.*\n.*\n.*\n  drafts for new conversations: 3/);

    //Without a workspace: its own. An unknown one or an empty prompt fails
    await draftNewConversation.handler({ workspace_id: undefined, prompt: "For here", attachments: undefined }, undefined);
    assert.deepEqual(Object.values(await api.getDrafts({ taskId: ownTaskId })).map(d => [d.text, d.number]), [["For here", 1]]);
    assert.match(text(await draftNewConversation.handler({ workspace_id: "nope", prompt: "x", attachments: undefined }, undefined)), /no workspace with id 'nope'/);
    assert.match(text(await draftNewConversation.handler({ workspace_id: targetTaskId, prompt: " ", attachments: undefined }, undefined)), /empty/);
  } finally {
    draftEvents.off("set", listener);
  }

  assert.ok(allowedTools.has("mcp__hooivork__draft_new_conversation") && allowedTools.has("mcp__hooivork__list_workspaces"));
  assert.match(toolInstructions, /draft_new_conversation/);
});

/** A 1×1 PNG */
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** A folder with files for Claude to attach */
function makeSources() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hooivork-sources-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, "other"));
  writeFileSync(path.join(dir, "mockup.html"), "<p>Mockup</p>");
  writeFileSync(path.join(dir, "mockup.png"), png);
  writeFileSync(path.join(dir, "other", "mockup.png"), png);
  return dir;
}

test("Claude can attach files to a draft: they are checked and copied into the draft", async () => {
  const { workspaceTools, toolInstructions } = await import("../src/server/tools.ts");
  const { maxDraftFileBytes } = await import("../src/server/drafts.ts");
  const sources = makeSources();
  const taskId = await api.addTask({ title: "Attachments", folders: [{ type: "folder", value: home }] });
  const { draftNewConversation } = workspaceTools(taskId);
  const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map(block => block.text ?? "").join("");
  const draftWith = (attachments: string[]) => draftNewConversation.handler({ workspace_id: undefined, prompt: "Build the viewer", attachments }, undefined);

  const result = await draftWith([path.join(sources, "mockup.html"), path.join(sources, "mockup.png"), path.join(sources, "other", "mockup.png")]);
  assert.match(text(result), /Draft #1 with 3 attached files/);
  const [[draftId, stored]] = Object.entries(await api.getDrafts({ taskId }));
  assert.deepEqual(stored.files, [{ name: "mockup.html", size: 13 }, { name: "mockup.png", size: png.length }, { name: "mockup (2).png", size: png.length }]);
  const dir = getDraftFilesDir(taskId, draftId);
  assert.equal(readFileSync(path.join(dir, "mockup.html"), "utf8"), "<p>Mockup</p>");
  assert.ok(existsSync(path.join(dir, "mockup (2).png")));

  //What a browser saves doesn't change the files; clearing the text keeps a draft that has files
  await api.saveDraft({ taskId, convId: draftId, draft: { ...draft("Changed"), files: [] } as never });
  assert.equal((await api.getDrafts({ taskId }))[draftId].files!.length, 3);
  await api.saveDraft({ taskId, convId: draftId, draft: null });
  assert.deepEqual((await api.getDrafts({ taskId }))[draftId], { text: "", selectionStart: 0, selectionEnd: 0, selectionDirection: "none", number: 1, created: stored.created, files: stored.files });

  //Removing files: only those it lists. Without text, the last one takes the draft along
  await assert.rejects(api.removeDraftFile({ taskId, draftId, name: "../drafts.json" }), /no file/);
  await api.removeDraftFile({ taskId, draftId, name: "mockup (2).png" });
  assert.ok(!existsSync(path.join(dir, "mockup (2).png")));
  await api.removeDraftFile({ taskId, draftId, name: "mockup.png" });
  await api.removeDraftFile({ taskId, draftId, name: "mockup.html" });
  assert.deepEqual(await api.getDrafts({ taskId }), {});
  assert.ok(!existsSync(dir));

  //Refused: nothing is copied, no draft is added
  const refusals: Array<[string[], RegExp]> = [
    [["mockup.html"], /absolute path/],
    [[path.join(sources, "missing.txt")], /doesn't exist/],
    [[path.join(sources, "other")], /only regular files/],
    [Array(21).fill(path.join(sources, "mockup.png")), /At most 20 files/]
  ];
  writeFileSync(path.join(sources, "big.bin"), Buffer.alloc(maxDraftFileBytes + 1));
  refusals.push([[path.join(sources, "mockup.png"), path.join(sources, "big.bin")], /larger than 10 MB/]);
  writeFileSync(path.join(sources, "nine.bin"), Buffer.alloc(9 * 1024 * 1024));
  refusals.push([Array(3).fill(path.join(sources, "nine.bin")), /larger than 25 MB together/]);
  for (const [attachments, expected] of refusals) {
    const refused = await draftWith(attachments);
    assert.equal(refused.isError, true);
    assert.match(text(refused), expected);
  }
  assert.deepEqual(await api.getDrafts({ taskId }), {});
  assert.ok(!existsSync(path.join(getDraftsPath(taskId), "..", "drafts")) || readdirSync(path.join(getDraftsPath(taskId), "..", "drafts")).length === 0);

  assert.match(toolInstructions, /attachments/);
  assert.match(toolInstructions, /Never put files of your own anywhere in Hooivork's data folder/);
});

test("sending a draft hands its files to the new conversation, which keeps them until it is removed", async () => {
  const { addNewConversationDraft } = await import("../src/server/drafts.ts");
  const sources = makeSources();
  const taskId = await api.addTask({ title: "Sending", folders: [{ type: "folder", value: home }] });
  const targetTaskId = await api.addTask({ title: "Elsewhere", folders: [{ type: "folder", value: home }] });
  const { id: draftId } = await addNewConversationDraft(taskId, "Build the viewer", [path.join(sources, "mockup.html"), path.join(sources, "mockup.png")]);

  startedTurns.length = 0;
  const convId = await api.startConversation({ taskId, prompt: "Build the viewer, as in the mockup", draftId });
  const files = getConversationFilesDir(taskId, convId);
  assert.deepEqual(await api.getDrafts({ taskId }), {}, "the draft is gone");
  assert.ok(!existsSync(getDraftFilesDir(taskId, draftId)));
  assert.deepEqual(readdirSync(files).sort(), ["mockup.html", "mockup.png"]);

  const [turn] = startedTurns;
  assert.equal(turn.convId, convId);
  assert.equal(turn.prompt, `Build the viewer, as in the mockup\n\nFiles handed over with this message (copies that Hooivork keeps with this conversation; the images among them are attached too):\n- ${path.join(files, "mockup.html")}\n- ${path.join(files, "mockup.png")}`);
  assert.deepEqual(turn.images, [{ mimeType: "image/png", data: png.toString("base64") }]);
  assert.ok(turn.additionalDirectories.includes(files), "Claude may read them");

  //The next turns may read them too
  await api.sendMessage({ taskId, convId, text: "And now?" });
  assert.ok(startedTurns[1].additionalDirectories.includes(files));

  //They move along with the conversation, and go when it is removed
  await api.moveConversation({ taskId, convId, targetTaskId });
  const moved = getConversationFilesDir(targetTaskId, convId);
  assert.ok(!existsSync(files) && existsSync(path.join(moved, "mockup.png")));
  await api.removeConversation({ taskId: targetTaskId, convId });
  assert.ok(!existsSync(moved));

  //A draft without files starts as before; discarding a draft deletes its files; so does deleting the workspace
  const { id: plainId } = await addNewConversationDraft(taskId, "Plain");
  startedTurns.length = 0;
  await api.startConversation({ taskId, prompt: "Plain", draftId: plainId });
  assert.equal(startedTurns[0].prompt, "Plain");
  const { id: discardedId } = await addNewConversationDraft(taskId, "Never mind", [path.join(sources, "mockup.png")]);
  await api.discardDraft({ taskId, draftId: discardedId });
  assert.ok(!existsSync(getDraftFilesDir(taskId, discardedId)));
  assert.deepEqual(await api.getDrafts({ taskId }), {});
  const { id: keptId } = await addNewConversationDraft(taskId, "Kept", [path.join(sources, "mockup.png")]);
  await api.deleteTask({ taskId });
  assert.ok(!existsSync(getDraftFilesDir(taskId, keptId)));
});

test("a draft for a new conversation has the id of the conversation it becomes, so its link leads there", async () => {
  const { workspaceTools } = await import("../src/server/tools.ts");
  const { parseConversationUrl } = await import("../src/shared/links.ts");
  const taskId = await api.addTask({ title: "Linked draft", folders: [{ type: "folder", value: home }] });
  const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map(block => block.text ?? "").join("");

  //Claude's draft comes with its link
  const answer = text(await workspaceTools(taskId).draftNewConversation.handler({ workspace_id: undefined, prompt: "Linked", attachments: undefined }, undefined));
  const url = /Its link, which opens the draft now and the conversation once the user sends it: (\S+)$/.exec(answer)?.[1];
  assert.ok(url, answer);
  const link = parseConversationUrl(url, new URL(url).origin)!;
  assert.equal(link.taskId, taskId);
  const draftId = Object.keys(await api.getDrafts({ taskId })).find(id => id.startsWith("new-"))!;
  assert.equal(draftId, `new-${link.convId}`);

  //Before it's sent the link leads to the draft, after that to the conversation, with the same id
  assert.deepEqual(await api.resolveConversationLink(link), { taskId, convId: draftId, archived: false, problem: "" });
  const convId = await api.startConversation({ taskId, prompt: "Linked", draftId });
  assert.equal(convId, link.convId);
  assert.deepEqual(await api.resolveConversationLink(link), { taskId, convId, archived: false, problem: "" });

  //A draft whose id another conversation has (eg. the drafts of older versions, all new-000000000000) gets a new one
  const otherId = await api.startConversation({ taskId, prompt: "Again", draftId });
  assert.notEqual(otherId, convId);
  assert.match(otherId, /^[0-9a-f]{12}$/);

  //A discarded draft leads only to its workspace
  const discarded = `new-${"ab".repeat(6)}`;
  await api.saveDraft({ taskId, convId: discarded, draft: draft("Gone") });
  assert.equal((await api.resolveConversationLink({ taskId, convId: "ab".repeat(6) })).convId, discarded);
  await api.discardDraft({ taskId, draftId: discarded });
  const gone = await api.resolveConversationLink({ taskId, convId: "ab".repeat(6) });
  assert.equal(gone.convId, "");
  assert.match(gone.problem, /no longer exists in workspace 'Linked draft', nor a draft for it/);
});

test("two sends of one draft at once start two conversations with different ids", async () => {
  const taskId = await api.addTask({ title: "Double send", folders: [{ type: "folder", value: home }] });
  const draftId = `new-${"c9".repeat(6)}`;
  await api.saveDraft({ taskId, convId: draftId, draft: { ...draft("Hello"), number: 1, created: new Date().toISOString() } });
  startedTurns.length = 0;
  const convIds = await Promise.all([
    api.startConversation({ taskId, prompt: "Hello", draftId }),
    api.startConversation({ taskId, prompt: "Hello", draftId })
  ]);
  assert.equal(new Set(convIds).size, 2, "each send is a conversation of its own");
  assert.equal(convIds[0], "c9".repeat(6), "the first one has the draft's conversation id");
  const { readState } = await import("../src/server/state.ts");
  const stored = (await readState()).tasks.find(t => t.id === taskId)!.conversations.map(c => c.id);
  assert.equal(new Set(stored).size, stored.length, "no two conversations of the workspace share an id");
  assert.deepEqual(startedTurns.map(t => t.convId).sort(), [...convIds].sort());
});
