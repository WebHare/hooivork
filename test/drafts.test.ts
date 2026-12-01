/* Tests for the drafts in the message box, through the API. They run against a temporary data folder */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { createAPI } = await import("../src/server/api.ts");
const { getDraftsPath } = await import("../src/server/config.ts");
const { updateState, getTask, newConversationId } = await import("../src/server/state.ts");

const api = createAPI({
  conversations: { interrupt() {}, isActive: () => false, moveToTask() {}, getLive: () => ({ running: false, background: [], requests: [] }), hasRun: () => false } as never,
  terminals: {} as never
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

    //A draft for an existing conversation doesn't count
    await api.saveDraft({ taskId, convId: newId(1), draft: null });
    await api.saveDraft({ taskId, convId, draft: draft("For the conversation") });
    assert.deepEqual(changes, [taskId, taskId, taskId, taskId]);
    assert.equal((await statusOf()).status, "new");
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
  assert.match(listed, new RegExp(`- Claude's own \\(this conversation's workspace\\)\\n  id: ${ownTaskId}\\n  folders: `));
  assert.match(listed, new RegExp(`- Target\\n  id: ${targetTaskId}\\n`));

  const pushed: unknown[] = [];
  const listener = (...args: unknown[]) => pushed.push(args);
  draftEvents.on("set", listener);
  try {
    //The user's own draft #1 is there already
    await api.saveDraft({ taskId: targetTaskId, convId: newId(1), draft: { ...draft("Mine"), number: 1 } });
    const result = await draftNewConversation.handler({ workspace_id: targetTaskId, prompt: "Fix the tests" }, undefined);
    assert.equal(result.isError, undefined);
    assert.match(text(result), /Draft #2.*'Target'.*decides whether to send/);
    const drafts = await api.getDrafts({ taskId: targetTaskId });
    const [addedId, added] = Object.entries(drafts).find(([id]) => id !== newId(1))!;
    assert.match(addedId, /^new-[0-9a-f]{12}$/);
    assert.deepEqual(added, { text: "Fix the tests", selectionStart: 13, selectionEnd: 13, selectionDirection: "none", number: 2, created: added.created });
    assert.deepEqual(pushed, [[targetTaskId, addedId, added]]);
    assert.equal(drafts[newId(1)].text, "Mine", "what the user typed is never replaced");
    assert.equal((await api.listTasks()).find(t => t.id === targetTaskId)!.status, "draft");

    //Another one: draft #3
    assert.match(text(await draftNewConversation.handler({ workspace_id: targetTaskId, prompt: "Something else" }, undefined)), /Draft #3/);
    assert.match(text(await listWorkspaces.handler({}, undefined)), /- Target\n.*\n.*\n.*\n  drafts for new conversations: 3/);

    //Without a workspace: its own. An unknown one or an empty prompt fails
    await draftNewConversation.handler({ workspace_id: undefined, prompt: "For here" }, undefined);
    assert.deepEqual(Object.values(await api.getDrafts({ taskId: ownTaskId })).map(d => [d.text, d.number]), [["For here", 1]]);
    assert.match(text(await draftNewConversation.handler({ workspace_id: "nope", prompt: "x" }, undefined)), /no workspace with id 'nope'/);
    assert.match(text(await draftNewConversation.handler({ workspace_id: targetTaskId, prompt: " " }, undefined)), /empty/);
  } finally {
    draftEvents.off("set", listener);
  }

  assert.ok(allowedTools.has("mcp__hooivork__draft_new_conversation") && allowedTools.has("mcp__hooivork__list_workspaces"));
  assert.match(toolInstructions, /draft_new_conversation/);
});
