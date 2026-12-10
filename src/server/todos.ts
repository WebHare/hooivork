/* A workspace's todo list: the user's own todos and reminders for the workspace (see doc/ui.md). Used by the API (the UI) and
   by Claude's add_todo, list_todos and set_todo_done tools (tools.ts). Changing it doesn't count as updating the workspace.
   Each item records who added and completed it: you, or Claude in which conversation and tool call */

import { getWorkspace, getTodo, newTodoId, readState, updateState, type HooivorkState, type TodoActor } from "./state.ts";

/** Who added or completed an item, as the UI shows it: you, or Claude in a conversation (with its name and current
    workspace, to link to it). null when it isn't known (items from before this was recorded) */
export type TodoActorInfo = { by: "you" } | {
  by: "claude";
  /** The workspace the conversation is in now, "" if it no longer exists */
  workspaceId: string;
  convId: string;
  /** The conversation's name, "" if it no longer exists */
  name: string;
  /** The tool call that did it, to link to that spot in the chat. "" if unknown */
  toolUseId: string;
} | null;

export interface TodoItem {
  id: string;
  title: string;
  /** When it was added (ISO date) */
  created: string;
  /** When it was completed (ISO date), "" while it's still to do */
  done: string;
  createdBy: TodoActorInfo;
  /** null while it's still to do */
  doneBy: TodoActorInfo;
}

function describeActor(state: HooivorkState, actor: TodoActor | undefined): TodoActorInfo {
  if (!actor)
    return null;
  if (actor === "you")
    return { by: "you" };
  const workspace = state.workspaces.find(t => t.conversations.some(c => c.id === actor.convId));
  const conv = workspace?.conversations.find(c => c.id === actor.convId);
  return { by: "claude", workspaceId: workspace?.id ?? "", convId: actor.convId, name: conv?.name ?? "", toolUseId: actor.toolUseId ?? "" };
}

/** All items of the workspace's todo list, done or not, in the order they were added */
export async function listTodos(workspaceId: string): Promise<TodoItem[]> {
  const state = await readState();
  return (getWorkspace(state, workspaceId).todos ?? []).map(todo => ({
    id: todo.id, title: todo.title, created: todo.created, done: todo.done ?? "",
    createdBy: describeActor(state, todo.createdBy), doneBy: todo.done ? describeActor(state, todo.doneBy) : null
  }));
}

/** Mark an item as done (by `actor`), or as to do again (`done` false). Doesn't change anything when it is already so */
export async function setTodoDone(workspaceId: string, todoId: string, done: boolean, actor: TodoActor): Promise<void> {
  await updateState(state => {
    const todo = getTodo(getWorkspace(state, workspaceId), todoId);
    if (done && !todo.done) {
      todo.done = new Date().toISOString();
      todo.doneBy = actor;
    } else if (!done) {
      delete todo.done;
      delete todo.doneBy;
    }
  });
}

/** Add an item (by `actor`) to the end of the workspace's todo list. Returns its id */
export async function addTodo(workspaceId: string, title: string, actor: TodoActor): Promise<string> {
  if (!title?.trim())
    throw new Error("A todo item needs a title");
  return await updateState(state => {
    const workspace = getWorkspace(state, workspaceId);
    const id = newTodoId();
    (workspace.todos ??= []).push({ id, title: title.trim(), created: new Date().toISOString(), createdBy: actor });
    return id;
  });
}
