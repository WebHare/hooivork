/* Tests for a workspace's todo list, through the API. They run against a temporary data folder */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { createAPI } = await import("../src/server/api.ts");

const api = createAPI({ conversations: {} as never });

test("todo items can be added, renamed, completed and deleted", async () => {
  const workspaceId = await api.addWorkspace({ title: "Todos", folders: [{ type: "folder", value: home }] });
  const updated = (await api.getWorkspace({ workspaceId })).updated;
  assert.deepEqual(await api.listTodos({ workspaceId }), []);

  const first = await api.addTodo({ workspaceId, title: "  Write the tests " });
  const second = await api.addTodo({ workspaceId, title: "Ship it" });
  assert.deepEqual((await api.listTodos({ workspaceId })).map(t => [t.id, t.title, t.done]), [[first, "Write the tests", ""], [second, "Ship it", ""]]);

  await api.updateTodo({ workspaceId, todoId: first, done: true });
  const done = (await api.listTodos({ workspaceId }))[0].done;
  assert.ok(done, "a completed item records when");
  await api.updateTodo({ workspaceId, todoId: first, done: true });
  assert.equal((await api.listTodos({ workspaceId }))[0].done, done, "completing it again keeps the time");

  await api.updateTodo({ workspaceId, todoId: first, title: "Write more tests" });
  assert.deepEqual((await api.listTodos({ workspaceId }))[0], { id: first, title: "Write more tests", created: (await api.listTodos({ workspaceId }))[0].created, done, createdBy: { by: "you" }, doneBy: { by: "you" } });

  await api.updateTodo({ workspaceId, todoId: first, done: false });
  assert.equal((await api.listTodos({ workspaceId }))[0].done, "");
  assert.equal((await api.listTodos({ workspaceId }))[0].doneBy, null, "to do again: nobody completed it");

  await api.deleteTodo({ workspaceId, todoId: first });
  assert.deepEqual((await api.listTodos({ workspaceId })).map(t => t.id), [second]);

  assert.equal((await api.getWorkspace({ workspaceId })).updated, updated, "the todo list doesn't count as updating the workspace");

  //The workspace list counts the items, and the ones that are done
  await api.addTodo({ workspaceId, title: "Celebrate" });
  await api.updateTodo({ workspaceId, todoId: second, done: true });
  const row = (await api.listWorkspaces()).find(t => t.id === workspaceId)!;
  assert.deepEqual([row.todosDone, row.todos], [1, 2]);
});

test("todo items need a title and an existing workspace and item", async () => {
  const workspaceId = await api.addWorkspace({ title: "Checks", folders: [{ type: "folder", value: home }] });
  await assert.rejects(api.addTodo({ workspaceId, title: "  " }), /needs a title/);
  await assert.rejects(api.addTodo({ workspaceId: "nope", title: "x" }), /No such workspace/);
  const todoId = await api.addTodo({ workspaceId, title: "x" });
  await assert.rejects(api.updateTodo({ workspaceId, todoId, title: "" }), /needs a title/);
  await assert.rejects(api.updateTodo({ workspaceId, todoId: "nope", done: true }), /No such todo item/);
  await assert.rejects(api.deleteTodo({ workspaceId, todoId: "nope" }), /No such todo item/);
  assert.deepEqual((await api.listTodos({ workspaceId })).map(t => t.title), ["x"]);
});

test("Claude's add_todo and list_todos work on the workspace's todo list", async () => {
  const { todoTools, toolInstructions, allowedTools } = await import("../src/server/tools.ts");
  const workspaceId = await api.addWorkspace({ title: "Claude's todos", folders: [{ type: "folder", value: home }] });
  const { addTodo: addTool, listTodos: listTool, setTodoDone: setDoneTool } = todoTools(workspaceId, "c0ffee000001");
  const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map(block => block.text ?? "").join("");

  assert.equal(text(await listTool.handler({ workspace_id: undefined, include_completed: undefined }, undefined)), "Nothing left to do on the todo list.");
  assert.equal(text(await addTool.handler({ title: " Remind Arnold to deploy " }, undefined)), "Added to the todo list: Remind Arnold to deploy");
  await addTool.handler({ title: "Call Jan" }, undefined);
  assert.deepEqual((await api.listTodos({ workspaceId })).map(t => t.title), ["Remind Arnold to deploy", "Call Jan"]);

  await api.updateTodo({ workspaceId, todoId: (await api.listTodos({ workspaceId }))[1].id, done: true });
  assert.match(text(await listTool.handler({ workspace_id: undefined, include_completed: undefined }, undefined)), /^- \[ \] Remind Arnold to deploy \(id \w+\)$/);
  assert.match(text(await listTool.handler({ workspace_id: undefined, include_completed: true }, undefined)), /^- \[ \] Remind Arnold to deploy \(id \w+\)\n- \[x\] Call Jan \(completed .+, id \w+\)$/);

  const failed = await addTool.handler({ title: " " }, undefined);
  assert.equal(failed.isError, true);
  assert.match(text(failed), /needs a title/);

  //set_todo_done ticks an item off by its id, and reopens it
  const [deploy, call] = await api.listTodos({ workspaceId });
  assert.equal(text(await setDoneTool.handler({ workspace_id: undefined, todo_id: deploy.id, done: true }, undefined)), "Completed on the todo list: Remind Arnold to deploy");
  assert.match((await api.listTodos({ workspaceId }))[0].done, /^\d{4}-/);
  assert.equal(text(await setDoneTool.handler({ workspace_id: undefined, todo_id: deploy.id, done: true }, undefined)), "Completed on the todo list: Remind Arnold to deploy", "already done: still done");
  assert.equal(text(await setDoneTool.handler({ workspace_id: undefined, todo_id: deploy.id, done: false }, undefined)), "Back on the todo list: Remind Arnold to deploy");
  assert.equal((await api.listTodos({ workspaceId }))[0].done, "");
  assert.equal((await setDoneTool.handler({ workspace_id: undefined, todo_id: "nope", done: true }, undefined)).isError, true);
  assert.equal(call.title, "Call Jan");

  //Each item records which conversation and tool call added and completed it (the tool call id comes in _meta)
  const meta = (toolUseId: string) => ({ _meta: { "claudecode/toolUseId": toolUseId } });
  await addTool.handler({ title: "Rotate the token" }, meta("toolu_add"));
  const rotate = (await api.listTodos({ workspaceId })).at(-1)!;
  assert.deepEqual(rotate.createdBy, { by: "claude", workspaceId: "", convId: "c0ffee000001", name: "", toolUseId: "toolu_add" }, "a conversation that doesn't exist (anymore) has no name");
  assert.equal(rotate.doneBy, null);
  await setDoneTool.handler({ workspace_id: undefined, todo_id: rotate.id, done: true }, meta("toolu_done"));
  assert.deepEqual((await api.listTodos({ workspaceId })).at(-1)!.doneBy, { by: "claude", workspaceId: "", convId: "c0ffee000001", name: "", toolUseId: "toolu_done" });
  await api.updateTodo({ workspaceId, todoId: rotate.id, done: false });
  await api.updateTodo({ workspaceId, todoId: rotate.id, done: true });
  assert.deepEqual((await api.listTodos({ workspaceId })).at(-1)!.doneBy, { by: "you" }, "completed again by you");
  await addTool.handler({ title: "No id" }, undefined);
  assert.deepEqual((await api.listTodos({ workspaceId })).at(-1)!.createdBy, { by: "claude", workspaceId: "", convId: "c0ffee000001", name: "", toolUseId: "" }, "without a tool call id");
  assert.ok(allowedTools.has("mcp__hooivork__set_todo_done"), "allowed without asking");

  //list_todos and set_todo_done also work on another workspace's list, with workspace_id
  const otherId = await api.addWorkspace({ title: "Elsewhere", folders: [{ type: "folder", value: home }] });
  assert.equal(text(await listTool.handler({ workspace_id: otherId, include_completed: undefined }, undefined)), "Nothing left to do on the todo list of workspace 'Elsewhere'.");
  assert.equal(text(await listTool.handler({ workspace_id: otherId, include_completed: true }, undefined)), "The todo list of workspace 'Elsewhere' is empty.");
  const elsewhere = await api.addTodo({ workspaceId: otherId, title: "Renew the certificate" });
  assert.equal(text(await listTool.handler({ workspace_id: ` ${otherId} `, include_completed: undefined }, undefined)), `- [ ] Renew the certificate (id ${elsewhere})`);
  assert.equal(text(await setDoneTool.handler({ workspace_id: otherId, todo_id: elsewhere, done: true }, meta("toolu_other"))), "Completed on the todo list of workspace 'Elsewhere': Renew the certificate");
  assert.deepEqual((await api.listTodos({ workspaceId: otherId }))[0].doneBy, { by: "claude", workspaceId: "", convId: "c0ffee000001", name: "", toolUseId: "toolu_other" });
  assert.equal(text(await setDoneTool.handler({ workspace_id: otherId, todo_id: elsewhere, done: false }, undefined)), "Back on the todo list of workspace 'Elsewhere': Renew the certificate");
  assert.equal((await setDoneTool.handler({ workspace_id: undefined, todo_id: elsewhere, done: true }, undefined)).isError, true, "without workspace_id: only this workspace's items");
  assert.equal((await api.listTodos({ workspaceId: otherId }))[0].done, "");
  assert.equal(text(await setDoneTool.handler({ workspace_id: workspaceId, todo_id: deploy.id, done: true }, undefined)), "Completed on the todo list: Remind Arnold to deploy", "its own id: this workspace");
  const missing = await listTool.handler({ workspace_id: "nope", include_completed: undefined }, undefined);
  assert.equal(missing.isError, true);
  assert.match(text(missing), /no workspace with id 'nope'.*list_workspaces/);
  assert.equal((await setDoneTool.handler({ workspace_id: "nope", todo_id: elsewhere, done: true }, undefined)).isError, true);

  //Claude is told what the list is for
  assert.match(toolInstructions, /remind/);
  assert.match(toolInstructions, /add_todo/);
  assert.match(toolInstructions, /set_todo_done/);
});
