/* Tests for a task's todo list, through the API. They run against a temporary data folder */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { createAPI } = await import("../src/server/api.ts");

const api = createAPI({ conversations: {} as never, terminals: {} as never });

test("todo items can be added, renamed, completed and deleted", async () => {
  const taskId = await api.addTask({ title: "Todos", folders: [{ type: "folder", value: home }] });
  const updated = (await api.getTask({ taskId })).updated;
  assert.deepEqual(await api.listTodos({ taskId }), []);

  const first = await api.addTodo({ taskId, title: "  Write the tests " });
  const second = await api.addTodo({ taskId, title: "Ship it" });
  assert.deepEqual((await api.listTodos({ taskId })).map(t => [t.id, t.title, t.done]), [[first, "Write the tests", ""], [second, "Ship it", ""]]);

  await api.updateTodo({ taskId, todoId: first, done: true });
  const done = (await api.listTodos({ taskId }))[0].done;
  assert.ok(done, "a completed item records when");
  await api.updateTodo({ taskId, todoId: first, done: true });
  assert.equal((await api.listTodos({ taskId }))[0].done, done, "completing it again keeps the time");

  await api.updateTodo({ taskId, todoId: first, title: "Write more tests" });
  assert.deepEqual((await api.listTodos({ taskId }))[0], { id: first, title: "Write more tests", created: (await api.listTodos({ taskId }))[0].created, done, createdBy: { by: "you" }, doneBy: { by: "you" } });

  await api.updateTodo({ taskId, todoId: first, done: false });
  assert.equal((await api.listTodos({ taskId }))[0].done, "");
  assert.equal((await api.listTodos({ taskId }))[0].doneBy, null, "to do again: nobody completed it");

  await api.deleteTodo({ taskId, todoId: first });
  assert.deepEqual((await api.listTodos({ taskId })).map(t => t.id), [second]);

  assert.equal((await api.getTask({ taskId })).updated, updated, "the todo list doesn't count as updating the task");

  //The task list counts the items, and the ones that are done
  await api.addTodo({ taskId, title: "Celebrate" });
  await api.updateTodo({ taskId, todoId: second, done: true });
  const row = (await api.listTasks()).find(t => t.id === taskId)!;
  assert.deepEqual([row.todosDone, row.todos], [1, 2]);
});

test("todo items need a title and an existing task and item", async () => {
  const taskId = await api.addTask({ title: "Checks", folders: [{ type: "folder", value: home }] });
  await assert.rejects(api.addTodo({ taskId, title: "  " }), /needs a title/);
  await assert.rejects(api.addTodo({ taskId: "nope", title: "x" }), /No such workspace/);
  const todoId = await api.addTodo({ taskId, title: "x" });
  await assert.rejects(api.updateTodo({ taskId, todoId, title: "" }), /needs a title/);
  await assert.rejects(api.updateTodo({ taskId, todoId: "nope", done: true }), /No such todo item/);
  await assert.rejects(api.deleteTodo({ taskId, todoId: "nope" }), /No such todo item/);
  assert.deepEqual((await api.listTodos({ taskId })).map(t => t.title), ["x"]);
});

test("Claude's add_todo and list_todos work on the task's todo list", async () => {
  const { todoTools, toolInstructions, allowedTools } = await import("../src/server/tools.ts");
  const taskId = await api.addTask({ title: "Claude's todos", folders: [{ type: "folder", value: home }] });
  const { addTodo: addTool, listTodos: listTool, setTodoDone: setDoneTool } = todoTools(taskId, "c0ffee000001");
  const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map(block => block.text ?? "").join("");

  assert.equal(text(await listTool.handler({ include_completed: undefined }, undefined)), "Nothing left to do on the todo list.");
  assert.equal(text(await addTool.handler({ title: " Remind Arnold to deploy " }, undefined)), "Added to the todo list: Remind Arnold to deploy");
  await addTool.handler({ title: "Call Jan" }, undefined);
  assert.deepEqual((await api.listTodos({ taskId })).map(t => t.title), ["Remind Arnold to deploy", "Call Jan"]);

  await api.updateTodo({ taskId, todoId: (await api.listTodos({ taskId }))[1].id, done: true });
  assert.match(text(await listTool.handler({ include_completed: undefined }, undefined)), /^- \[ \] Remind Arnold to deploy \(id \w+\)$/);
  assert.match(text(await listTool.handler({ include_completed: true }, undefined)), /^- \[ \] Remind Arnold to deploy \(id \w+\)\n- \[x\] Call Jan \(completed .+, id \w+\)$/);

  const failed = await addTool.handler({ title: " " }, undefined);
  assert.equal(failed.isError, true);
  assert.match(text(failed), /needs a title/);

  //set_todo_done ticks an item off by its id, and reopens it
  const [deploy, call] = await api.listTodos({ taskId });
  assert.equal(text(await setDoneTool.handler({ todo_id: deploy.id, done: true }, undefined)), "Completed on the todo list: Remind Arnold to deploy");
  assert.match((await api.listTodos({ taskId }))[0].done, /^\d{4}-/);
  assert.equal(text(await setDoneTool.handler({ todo_id: deploy.id, done: true }, undefined)), "Completed on the todo list: Remind Arnold to deploy", "already done: still done");
  assert.equal(text(await setDoneTool.handler({ todo_id: deploy.id, done: false }, undefined)), "Back on the todo list: Remind Arnold to deploy");
  assert.equal((await api.listTodos({ taskId }))[0].done, "");
  assert.equal((await setDoneTool.handler({ todo_id: "nope", done: true }, undefined)).isError, true);
  assert.equal(call.title, "Call Jan");

  //Each item records which conversation and tool call added and completed it (the tool call id comes in _meta)
  const meta = (toolUseId: string) => ({ _meta: { "claudecode/toolUseId": toolUseId } });
  await addTool.handler({ title: "Rotate the token" }, meta("toolu_add"));
  const rotate = (await api.listTodos({ taskId })).at(-1)!;
  assert.deepEqual(rotate.createdBy, { by: "claude", taskId: "", convId: "c0ffee000001", name: "", toolUseId: "toolu_add" }, "a conversation that doesn't exist (anymore) has no name");
  assert.equal(rotate.doneBy, null);
  await setDoneTool.handler({ todo_id: rotate.id, done: true }, meta("toolu_done"));
  assert.deepEqual((await api.listTodos({ taskId })).at(-1)!.doneBy, { by: "claude", taskId: "", convId: "c0ffee000001", name: "", toolUseId: "toolu_done" });
  await api.updateTodo({ taskId, todoId: rotate.id, done: false });
  await api.updateTodo({ taskId, todoId: rotate.id, done: true });
  assert.deepEqual((await api.listTodos({ taskId })).at(-1)!.doneBy, { by: "you" }, "completed again by you");
  await addTool.handler({ title: "No id" }, undefined);
  assert.deepEqual((await api.listTodos({ taskId })).at(-1)!.createdBy, { by: "claude", taskId: "", convId: "c0ffee000001", name: "", toolUseId: "" }, "without a tool call id");
  assert.ok(allowedTools.has("mcp__hooivork__set_todo_done"), "allowed without asking");

  //Claude is told what the list is for
  assert.match(toolInstructions, /remind/);
  assert.match(toolInstructions, /add_todo/);
  assert.match(toolInstructions, /set_todo_done/);
});
