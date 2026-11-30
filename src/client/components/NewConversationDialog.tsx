import { useState } from "react";
import { api, type TaskDetails } from "../api.ts";
import { ModelField, PermissionModeField, type NewConversationDefaults } from "./ConversationDialog.tsx";
import { Dialog, Field } from "./Dialog.tsx";
import { PromptInput, toPromptImages, type Attachment } from "./PromptInput.tsx";

/** Start a conversation. The permission mode and model start at the defaults for new conversations, and the ones it
    was started with become the new defaults (onStarted) */
export function NewConversationDialog({ task, defaults, onClose, onStarted }: {
  task: TaskDetails;
  defaults: NewConversationDefaults;
  onClose: () => void;
  onStarted: (convId: string, settings: NewConversationDefaults) => void;
}) {
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [permissionMode, setPermissionMode] = useState(defaults.permissionMode);
  const [model, setModel] = useState(defaults.model);

  return (
    <Dialog title={`New conversation for '${task.title}'`} okLabel="Start" onClose={onClose}
      onSubmit={async () => onStarted(await api.startConversation({ taskId: task.id, name, prompt, images: toPromptImages(attachments), permissionMode, model }), { permissionMode, model })}>
      <div className={task.workFolderError ? "error" : "hint"}>Starts in {task.workFolderError || task.workFolderPath}</div>
      <Field label="Name">
        <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder="Defaults to Claude's title for the conversation" />
      </Field>
      <Field label="Prompt">
        <PromptInput value={prompt} onChange={setPrompt} attachments={attachments} onAttachmentsChange={setAttachments} rows={10} required autoFocus placeholder="Paste or drop images to send them along" />
      </Field>
      <PermissionModeField value={permissionMode} onChange={setPermissionMode} />
      <ModelField value={model} onChange={setModel} />
    </Dialog>
  );
}
