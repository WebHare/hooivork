/* A todo item's properties: its text (in a text area, to read and edit a long one), whether it's done, and when and
   by whom it was added and completed, with a link to the conversation (at the tool call) when that was Claude. See
   "Workspace todo lists" in doc/ui.md */

import { useState } from "react";
import { conversationHash, type ConversationLink } from "../../shared/links.ts";
import { api, type TodoRow } from "../api.ts";
import { openConversationLink } from "../links.ts";
import { Dialog, Field } from "./Dialog.tsx";

const formatTime = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** Who added or completed it: "by you", or "by Claude in <link to the conversation>". Nothing when it isn't known */
function ActorLine({ actor, onOpen }: { actor: TodoRow["createdBy"]; onOpen: (link: ConversationLink) => void }) {
  if (!actor)
    return null;
  if (actor.by === "you")
    return <div className="todo-props__by">by you</div>;
  if (!actor.workspaceId)
    return <div className="todo-props__by">by Claude, in a conversation that no longer exists</div>;
  const link: ConversationLink = { workspaceId: actor.workspaceId, convId: actor.convId, ...actor.toolUseId && { anchor: actor.toolUseId } };
  return <div className="todo-props__by">
    by Claude in <a href={conversationHash(link)} title={actor.toolUseId ? "Open the conversation at this spot" : "Open the conversation"}
      onClick={event => {
        event.preventDefault();
        onOpen(link);
      }}>{actor.name}</a>
  </div>;
}

export function TodoDialog({ workspaceId, todo, onClose }: { workspaceId: string; todo: TodoRow; onClose: () => void }) {
  const [title, setTitle] = useState(todo.title);
  const [done, setDone] = useState(Boolean(todo.done));

  async function submit() {
    //An item is one line (see the field below the list)
    const newTitle = title.replace(/\s*\n\s*/g, " ").trim();
    if (!newTitle)
      throw new Error("A todo item needs a title");
    if (newTitle !== todo.title || done !== Boolean(todo.done))
      await api.updateTodo({ workspaceId, todoId: todo.id, ...newTitle !== todo.title && { title: newTitle }, ...done !== Boolean(todo.done) && { done } });
  }

  function open(link: ConversationLink) {
    onClose();
    openConversationLink(link);
  }

  return (
    <Dialog title="Todo item" onSubmit={submit} onClose={onClose}>
      <Field label="Todo">
        <textarea className="todo-props__title" value={title} rows={5} autoFocus onChange={e => setTitle(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { //Enter is OK, like in the other dialogs
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }} />
      </Field>
      <label className="checkbox">
        <input type="checkbox" checked={done} onChange={e => setDone(e.target.checked)} /> Done
      </label>
      <dl className="todo-props__times">
        <dt>Created</dt>
        <dd>{formatTime(todo.created)}<ActorLine actor={todo.createdBy} onOpen={open} /></dd>
        <dt>Completed</dt>
        <dd>{todo.done
          ? <>{formatTime(todo.done)}<ActorLine actor={todo.doneBy} onOpen={open} /></>
          : <span className="todo-props__by">Not yet</span>}</dd>
      </dl>
    </Dialog>
  );
}
