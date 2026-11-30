import { useState } from "react";
import { api, type TaskDetails } from "../api.ts";
import { ModelField, PermissionModeField } from "./ConversationDialog.tsx";
import { Dialog, Field } from "./Dialog.tsx";

export function NewConversationDialog({ task, onClose, onStarted }: { task: TaskDetails; onClose: () => void; onStarted: (convId: string) => void }) {
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [permissionMode, setPermissionMode] = useState("");
  const [model, setModel] = useState("");

  return (
    <Dialog title={`New conversation for '${task.title}'`} okLabel="Start" onClose={onClose}
      onSubmit={async () => onStarted(await api.startConversation({ taskId: task.id, name, prompt, permissionMode, model }))}>
      <div className={task.workFolderError ? "error" : "hint"}>Starts in {task.workFolderError || task.workFolderPath}</div>
      <Field label="Name">
        <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder="Defaults to Claude's title for the conversation" />
      </Field>
      <Field label="Prompt">
        <textarea value={prompt} onChange={e => setPrompt(e.target.value)} rows={10} required autoFocus />
      </Field>
      <PermissionModeField value={permissionMode} onChange={setPermissionMode} />
      <ModelField value={model} onChange={setModel} />
    </Dialog>
  );
}
