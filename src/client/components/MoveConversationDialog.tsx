/* Move a conversation or terminal to another workspace: the keyboard's way to do what dragging it onto a workspace
   does (and the way while the workspaces column is collapsed). See "Moving a conversation" in doc/ui.md */

import { useState } from "react";
import { api, type ConversationRow, type TaskRow } from "../api.ts";
import { Dialog, Field } from "./Dialog.tsx";

export function MoveConversationDialog({ conversation, tasks, onClose, onMoved }: {
  conversation: ConversationRow & { taskId: string };
  tasks: TaskRow[];
  onClose: () => void;
  /** After the move, with the workspace it went to */
  onMoved: (taskId: string) => void;
}) {
  const others = tasks.filter(t => t.id !== conversation.taskId).toSorted((a, b) => a.title.localeCompare(b.title));
  const [target, setTarget] = useState(others[0]?.id ?? "");

  async function move() {
    if (!target)
      throw new Error("Choose a workspace");
    await api.moveConversation({ taskId: conversation.taskId, convId: conversation.id, targetTaskId: target });
    onMoved(target);
  }

  return (
    <Dialog title={`Move '${conversation.name}'`} okLabel="Move" onClose={onClose} onSubmit={move}>
      <Field label="To workspace">
        <select value={target} onChange={e => setTarget(e.target.value)} autoFocus>
          {others.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select>
      </Field>
      {conversation.type === "claude" && <div className="hint">It keeps working in {conversation.cwd}, and gets the other folders of its new workspace from its next turn on.</div>}
    </Dialog>
  );
}
