/* Tests for archiving workspaces (workspaces in the code), through the API: an archived workspace is read-only, along with
   everything in it, and it no longer counts. They run against a temporary data folder */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { createAPI } = await import("../src/server/api.ts");
const { getWorkspace, newConversationId, readState, updateState } = await import("../src/server/state.ts");
const { addNewConversationDraft } = await import("../src/server/drafts.ts");

/** Whether a conversation is running: the only thing the status of the tests depends on */
let running = false;
const conversations = {
  getLive: () => ({ requests: [], running, error: "", background: [] }),
  hasRun: () => true,
  isActive: () => running
};
const api = createAPI({ conversations: conversations as never });

const primary = path.join(home, "project");
const other = path.join(home, "other");
for (const dir of [primary, other])
  mkdirSync(dir);

const folder = (value: string) => ({ type: "folder", value });

/** Add a finished Claude conversation to a workspace, the way a turn leaves it */
async function addConversation(workspaceId: string, name: string, extra: { unread?: boolean } = {}): Promise<string> {
  const id = newConversationId();
  const started = new Date().toISOString();
  await updateState(state => {
    getWorkspace(state, workspaceId).conversations.push({ id, sessionId: `session-${id}`, name, prompt: "Hello", started, startFolder: primary, cwd: primary, ...extra });
  });
  return id;
}

async function rowOf(workspaceId: string) {
  const row = (await api.listWorkspaces()).find(t => t.id === workspaceId);
  assert.ok(row, "the workspace is listed");
  return row;
}

test("a workspace is archived when all its conversations are done, and it no longer counts", async () => {
  const workspaceId = await api.addWorkspace({ title: "Finished work", folders: [folder(primary)] });
  const archivedChat = await addConversation(workspaceId, "Archived on its own");
  await api.archiveConversation({ workspaceId, convId: archivedChat });
  const convId = await addConversation(workspaceId, "Unread chat", { unread: true });

  running = true;
  await assert.rejects(api.archiveWorkspace({ workspaceId }), /Only a workspace whose conversations are all Done or Dismissed/);
  running = false;

  assert.equal((await rowOf(workspaceId)).canArchive, true);
  assert.equal((await rowOf(workspaceId)).waiting, 1, "an unread conversation waits for you");
  await api.archiveWorkspace({ workspaceId });

  const row = await rowOf(workspaceId);
  assert.equal(row.status, "archived");
  assert.equal(row.statusLabel, "Archived");
  assert.notEqual(row.archived, "");
  assert.deepEqual([row.canArchive, row.waiting, row.working, row.unread], [false, 0, 0, 0], "it no longer counts");
  const stored = (await readState()).workspaces.find(t => t.id === workspaceId);
  assert.equal(stored?.conversations.find(c => c.id === convId)?.unread, undefined, "its conversations are marked read");

  //Its conversations are read-only with it, the ones archived on their own too
  const listed = await api.listConversations({ workspaceId });
  for (const conv of listed) {
    assert.notEqual(conv.archived, "");
    assert.equal(conv.workspaceArchived, true);
    assert.deepEqual([conv.status, conv.canSend, conv.canStop, conv.canMove, conv.canArchive], ["archived", false, false, false, false]);
  }
  assert.equal(listed.find(c => c.id === archivedChat)?.workspaceArchived, true);

  //Nothing in it can change, or continue (the same message as an archived conversation's, naming the workspace)
  const refused = /This workspace is archived: unarchive it first/;
  await assert.rejects(api.updateWorkspace({ workspaceId, title: "Changed", folders: [folder(primary)] }), refused);
  await assert.rejects(api.addTodo({ workspaceId, title: "Todo" }), refused);
  await assert.rejects(api.startConversation({ workspaceId, prompt: "Something new" }), refused);
  await assert.rejects(api.sendMessage({ workspaceId, convId, text: "Hi" }), refused);
  await assert.rejects(api.stopConversation({ workspaceId, convId }), refused);
  await assert.rejects(api.forkConversation({ workspaceId, convId, messageId: "m1" }), refused);
  await assert.rejects(api.moveConversation({ workspaceId, convId, targetWorkspaceId: (await api.addWorkspace({ title: "Target", folders: [folder(other)] })) }), refused);
  await assert.rejects(api.unarchiveConversation({ workspaceId, convId: archivedChat }), refused);
  await assert.rejects(api.archiveConversation({ workspaceId, convId }), refused);
});

test("an archived workspace is listed again once it is unarchived, and its conversations are as they were", async () => {
  const workspaceId = (await api.listWorkspaces()).find(t => t.title === "Finished work")!.id;
  await api.unarchiveWorkspace({ workspaceId });

  const row = await rowOf(workspaceId);
  assert.equal(row.archived, "");
  assert.equal(row.canArchive, true);
  const listed = await api.listConversations({ workspaceId });
  assert.notEqual(listed.find(c => c.name === "Archived on its own")?.archived, "", "the one archived on its own stays archived");
  assert.equal(listed.find(c => c.name === "Unread chat")?.archived, "");

  await api.updateWorkspace({ workspaceId, title: "Finished work", folders: [folder(primary)] });
  await api.addTodo({ workspaceId, title: "Back to work" });
});

test("a workspace with drafts for new conversations, or with a conversation that isn't done, can't be archived", async () => {
  const workspaceId = await api.addWorkspace({ title: "Drafts", folders: [folder(primary)] });
  const draft = await addNewConversationDraft(workspaceId, "Something for later");
  assert.equal((await rowOf(workspaceId)).canArchive, false);
  await assert.rejects(api.archiveWorkspace({ workspaceId }), /drafts for new conversations/);

  await api.discardDraft({ workspaceId, draftId: draft.id });
  await api.archiveWorkspace({ workspaceId }); //nothing in it: done with
  assert.notEqual((await rowOf(workspaceId)).archived, "");
});

test("an archived workspace can still be deleted", async () => {
  const workspaceId = (await api.listWorkspaces()).find(t => t.title === "Drafts")!.id;
  await api.deleteWorkspace({ workspaceId });
  assert.equal((await api.listWorkspaces()).some(t => t.id === workspaceId), false);
});

test("Claude's archive_conversation archives and unarchives other conversations, in any workspace", async () => {
  const { archiveTool, setBaseUrl } = { ...await import("../src/server/tools.ts"), ...await import("../src/server/config.ts") };
  setBaseUrl("127.0.0.1", 7782);
  const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map(block => block.text ?? "").join("");
  const own = await api.addWorkspace({ title: "Own", folders: [folder(primary)] });
  const elsewhere = await api.addWorkspace({ title: "Elsewhere", folders: [folder(other)] });
  const current = await addConversation(own, "Current");
  const finished = await addConversation(elsewhere, "Finished elsewhere", { unread: true });
  let ownRequests = 0;
  const tool = archiveTool(own, current, () => { ++ownRequests; return ""; }, conversations as never);
  const call = (params: { conversation_id?: string; unarchive?: boolean }) => tool.handler({ conversation_id: undefined, unarchive: undefined, ...params }, undefined);
  const archivedOf = async (workspaceId: string, convId: string) => (await api.listConversations({ workspaceId })).find(c => c.id === convId)!.archived;

  //Another conversation: right away, by its id or link
  const archived = await call({ conversation_id: finished });
  assert.equal(archived.isError, undefined);
  assert.equal(text(archived), `Archived the conversation 'Finished elsewhere' (http://127.0.0.1:7782/#!/workspace/${elsewhere}/conversation/${finished}).`);
  assert.notEqual(await archivedOf(elsewhere, finished), "");
  assert.match(text(await call({ conversation_id: finished })), /was archived already/);
  const link = `http://127.0.0.1:7782/#!/workspace/${elsewhere}/conversation/${finished}`;
  assert.match(text(await call({ conversation_id: link, unarchive: true })), /^Unarchived the conversation 'Finished elsewhere'/);
  assert.equal(await archivedOf(elsewhere, finished), "");
  assert.match(text(await call({ conversation_id: finished, unarchive: true })), /isn't archived/);

  //Only one that is Done or Dismissed, as in the UI
  running = true;
  const refused = await call({ conversation_id: finished });
  running = false;
  assert.equal(refused.isError, true);
  assert.match(text(refused), /Only a conversation that is Done or Dismissed can be archived/);

  //Nothing in an archived workspace can be unarchived
  await api.archiveConversation({ workspaceId: elsewhere, convId: finished });
  await api.archiveWorkspace({ workspaceId: elsewhere });
  assert.match(text(await call({ conversation_id: finished, unarchive: true })), /This workspace is archived: unarchive it first/);
  await api.unarchiveWorkspace({ workspaceId: elsewhere });

  //This conversation: when the turn ends, through the runner; it can't be unarchived while it runs
  assert.match(text(await call({})), /will be archived when this turn ends/);
  assert.match(text(await call({ conversation_id: current })), /will be archived when this turn ends/);
  assert.equal(ownRequests, 2);
  assert.match(text(await call({ unarchive: true })), /isn't archived/);
  const ownRefused = await archiveTool(own, current, () => "Not archived: because.").handler({ conversation_id: undefined, unarchive: undefined }, undefined);
  assert.deepEqual([ownRefused.isError, text(ownRefused)], [true, "Not archived: because."]);

  //Unknown ones and drafts for new conversations
  assert.match(text(await call({ conversation_id: "ffffffffffff" })), /There is no conversation 'ffffffffffff'/);
  const draft = await addNewConversationDraft(own, "Later");
  assert.match(text(await call({ conversation_id: draft.id })), /is a draft for a new conversation/);
});
