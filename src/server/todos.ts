/* A task's todo list: the user's own todos and reminders for the task (see doc/ui.md). Used by the API (the UI) and
   by Claude's add_todo and list_todos tools (tools.ts). Changing it doesn't count as updating the task */

import { getTask, getTodo, newTodoId, readState, updateState } from "./state.ts";

export interface TodoItem {
  id: string;
  title: string;
  /** When it was added (ISO date) */
  created: string;
  /** When it was completed (ISO date), "" while it's still to do */
  done: string;
}

/** All items of the task's todo list, done or not, in the order they were added */
export async function listTodos(taskId: string): Promise<TodoItem[]> {
  return (getTask(await readState(), taskId).todos ?? []).map(todo => ({ id: todo.id, title: todo.title, created: todo.created, done: todo.done ?? "" }));
}

/** Mark an item as done, or as to do again (`done` false). Doesn't change anything when it is already so */
export async function setTodoDone(taskId: string, todoId: string, done: boolean): Promise<void> {
  await updateState(state => {
    const todo = getTodo(getTask(state, taskId), todoId);
    if (done && !todo.done)
      todo.done = new Date().toISOString();
    else if (!done)
      delete todo.done;
  });
}

/** Add an item to the end of the task's todo list. Returns its id */
export async function addTodo(taskId: string, title: string): Promise<string> {
  if (!title?.trim())
    throw new Error("A todo item needs a title");
  return await updateState(state => {
    const task = getTask(state, taskId);
    const id = newTodoId();
    (task.todos ??= []).push({ id, title: title.trim(), created: new Date().toISOString() });
    return id;
  });
}
