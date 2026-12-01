/* Tests for the drafts in the message box, through the API. They run against a temporary data folder */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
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

const draft = (text: string, selectionStart = text.length, selectionEnd = selectionStart) => ({ text, selectionStart, selectionEnd, selectionDirection: "none" as const });

test("drafts are kept per conversation and for a new conversation", async () => {
  const taskId = await api.addTask({ title: "Drafts", folders: [{ type: "folder", value: home }] });
  const convId = await addConversation(taskId);
  assert.deepEqual(await api.getDrafts({ taskId }), {});

  await api.saveDraft({ taskId, convId: "", draft: draft("A new one", 2, 5) });
  await api.saveDraft({ taskId, convId, draft: { ...draft("For the conversation", 4, 0), selectionDirection: "backward" } });
  assert.deepEqual(await api.getDrafts({ taskId }), {
    "": draft("A new one", 2, 5),
    [convId]: { text: "For the conversation", selectionStart: 4, selectionEnd: 4, selectionDirection: "backward" } //end before start: clamped
  });
  assert.ok(existsSync(getDraftsPath(taskId)));

  //An empty text removes it, the file goes when the last one does
  await api.saveDraft({ taskId, convId: "", draft: draft("") });
  await api.saveDraft({ taskId, convId, draft: null });
  assert.deepEqual(await api.getDrafts({ taskId }), {});
  assert.ok(!existsSync(getDraftsPath(taskId)));
});

test("saves arriving in quick succession keep the last one", async () => {
  const taskId = await api.addTask({ title: "Quick", folders: [{ type: "folder", value: home }] });
  await Promise.all(["a", "ab", "abc"].map(text => api.saveDraft({ taskId, convId: "", draft: draft(text) })));
  assert.equal((await api.getDrafts({ taskId }))[""].text, "abc");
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
  await assert.rejects(api.getDrafts({ taskId: "nope" }), /No such workspace/);
  await assert.rejects(api.saveDraft({ taskId: targetTaskId, convId: "", draft: { text: 5 } as never }), /needs a text/);
});

test("a draft for a new conversation shows in the task's status, below what waits for you", async () => {
  const { draftEvents } = await import("../src/server/drafts.ts");
  const taskId = await api.addTask({ title: "Draft status", folders: [{ type: "folder", value: home }] });
  const statusOf = async () => (await api.listTasks()).find(t => t.id === taskId)!;
  assert.equal((await statusOf()).status, "");

  const changes: string[] = [];
  const listener = (id: string) => changes.push(id);
  draftEvents.on("changed", listener);
  try {
    await api.saveDraft({ taskId, convId: "", draft: draft("Half a") });
    await api.saveDraft({ taskId, convId: "", draft: draft("Half a prompt") }); //still there: no change
    assert.deepEqual(changes, [taskId]);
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
    await api.saveDraft({ taskId, convId: "", draft: null });
    await api.saveDraft({ taskId, convId, draft: draft("For the conversation") });
    assert.deepEqual(changes, [taskId, taskId]);
    assert.equal((await statusOf()).status, "new");
  } finally {
    draftEvents.off("changed", listener);
  }
});

test("Claude can list the workspaces and draft a new conversation, but never replaces a draft", async () => {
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
    const result = await draftNewConversation.handler({ workspace_id: targetTaskId, prompt: "Fix the tests" }, undefined);
    assert.equal(result.isError, undefined);
    assert.match(text(result), /'Target'.*decides whether to send/);
    assert.deepEqual((await api.getDrafts({ taskId: targetTaskId }))[""], { text: "Fix the tests", selectionStart: 13, selectionEnd: 13, selectionDirection: "none" });
    assert.deepEqual(pushed, [[targetTaskId, "", { text: "Fix the tests", selectionStart: 13, selectionEnd: 13, selectionDirection: "none" }]]);
    assert.equal((await api.listTasks()).find(t => t.id === targetTaskId)!.status, "draft");
    assert.match(text(await listWorkspaces.handler({}, undefined)), /- Target\n.*\n.*\n.*\n  has a draft for a new conversation/);

    //What the user typed is never replaced
    const refused = await draftNewConversation.handler({ workspace_id: targetTaskId, prompt: "Something else" }, undefined);
    assert.equal(refused.isError, true);
    assert.match(text(refused), /already has a draft/);
    assert.equal((await api.getDrafts({ taskId: targetTaskId }))[""].text, "Fix the tests");

    //Without a workspace: its own. An unknown one or an empty prompt fails
    await draftNewConversation.handler({ workspace_id: undefined, prompt: "For here" }, undefined);
    assert.equal((await api.getDrafts({ taskId: ownTaskId }))[""].text, "For here");
    assert.match(text(await draftNewConversation.handler({ workspace_id: "nope", prompt: "x" }, undefined)), /no workspace with id 'nope'/);
    assert.match(text(await draftNewConversation.handler({ workspace_id: targetTaskId, prompt: " " }, undefined)), /empty/);
  } finally {
    draftEvents.off("set", listener);
  }

  assert.ok(allowedTools.has("mcp__hooivork__draft_new_conversation") && allowedTools.has("mcp__hooivork__list_workspaces"));
  assert.match(toolInstructions, /draft_new_conversation/);
});
