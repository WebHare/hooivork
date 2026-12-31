/* Tests for putting the workspaces and conversations in an order of your own (order.ts), and the API calls for it.
   They run against a temporary data folder */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { applyListOrder, getListOrder, resetListOrder } = await import("../src/server/order.ts");
const { createAPI } = await import("../src/server/api.ts");
const { getWorkspace, newConversationId, updateState } = await import("../src/server/state.ts");

const conversations = {
  getLive: () => ({ requests: [], running: false, error: "", background: [] }),
  hasRun: () => true,
  isActive: () => false,
  moveToWorkspace: () => {}
};
const api = createAPI({ conversations: conversations as never });

const folder = path.join(home, "project");
mkdirSync(folder);

type Item = { id: string; n: number; position?: number };
const byN = (a: Item, b: Item) => b.n - a.n;
const ids = (items: Item[]) => getListOrder(items, byN).map(item => item.id);

test("the own order until the list is ordered by hand; new items come first", () => {
  const items: Item[] = [{ id: "a", n: 1 }, { id: "b", n: 3 }, { id: "c", n: 2 }];
  assert.deepEqual(ids(items), ["b", "c", "a"]);

  applyListOrder(items, byN, ["a", "b", "c"]);
  assert.deepEqual(ids(items), ["a", "b", "c"]);

  items.push({ id: "d", n: 0 });
  assert.deepEqual(ids(items), ["d", "a", "b", "c"]);

  resetListOrder(items);
  assert.deepEqual(ids(items), ["b", "c", "a", "d"]);
});

test("hidden items keep their places, unknown ids are ignored", () => {
  const items: Item[] = [{ id: "a", n: 4 }, { id: "hidden", n: 3 }, { id: "b", n: 2 }, { id: "c", n: 1 }];
  applyListOrder(items, byN, ["c", "nope", "b", "a"]);
  assert.deepEqual(ids(items), ["c", "hidden", "b", "a"]);
});

async function addConversation(workspaceId: string, name: string, started: string) {
  const id = newConversationId();
  await updateState(state => {
    getWorkspace(state, workspaceId).conversations.push({ id, sessionId: `session-${id}`, name, prompt: "Hello", started, startFolder: folder, cwd: folder });
  });
  return id;
}

test("the API lists in the order you gave, and resets it", async () => {
  const one = await api.addWorkspace({ title: "One", folders: [{ type: "folder", value: folder }] });
  const two = await api.addWorkspace({ title: "Two", folders: [{ type: "folder", value: folder }] });
  const listed = async () => (await api.listWorkspaces()).map(t => t.id);
  assert.deepEqual(await listed(), [two, one], "last updated first");

  await api.setWorkspaceOrder({ ids: [one, two] });
  assert.deepEqual(await listed(), [one, two]);
  assert.ok((await api.listWorkspaces()).every(t => t.ordered));

  await api.setWorkspaceOrder({ ids: null });
  assert.deepEqual(await listed(), [two, one]);
  await assert.rejects(api.setWorkspaceOrder({ ids: "x" as never }), /ids must be/);

  const older = await addConversation(one, "Older", "2026-01-01T00:00:00.000Z");
  const newer = await addConversation(one, "Newer", "2026-02-01T00:00:00.000Z");
  const convs = async (workspaceId: string) => (await api.listConversations({ workspaceId })).map(c => c.id);
  assert.deepEqual(await convs(one), [newer, older], "newest started first");
  await api.setConversationOrder({ workspaceId: one, ids: [older, newer] });
  assert.deepEqual(await convs(one), [older, newer]);

  //A conversation moved to another workspace comes first there, like a new one
  const third = await addConversation(two, "Third", "2025-01-01T00:00:00.000Z");
  const fourth = await addConversation(two, "Fourth", "2025-02-01T00:00:00.000Z");
  await api.setConversationOrder({ workspaceId: two, ids: [third, fourth] });
  await api.moveConversation({ workspaceId: one, convId: newer, targetWorkspaceId: two });
  assert.deepEqual(await convs(two), [newer, third, fourth]);

  await api.setConversationOrder({ workspaceId: two, ids: null });
  assert.deepEqual(await convs(two), [newer, fourth, third]);
});

test("the conversations of several workspaces at once, without the ones that don't exist", async () => {
  const add = (title: string) => api.addWorkspace({ title, folders: [{ type: "folder", value: folder }] });
  const [one, two] = [await add("One"), await add("Two")];
  await updateState(state => {
    getWorkspace(state, two).conversations.push({ id: newConversationId(), name: "In two", cwd: folder, started: new Date().toISOString() } as never);
  });
  const lists = await api.listConversationsOf({ workspaceIds: [one, two, "gone"] });
  assert.deepEqual(new Map(lists.map(list => [list.workspaceId, list.conversations.map(c => c.name)])), new Map([[one, []], [two, ["In two"]]]));
  assert.deepEqual(lists.find(list => list.workspaceId === two)!.conversations, await api.listConversations({ workspaceId: two }));
});
