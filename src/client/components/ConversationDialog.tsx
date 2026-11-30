/* The settings of a conversation: its name and, for a Claude conversation, its permission mode and model. They can
   be changed while Claude works: the running Claude Code switches right away (see doc/conversations.md) */

import { useState } from "react";
import { models, permissionModes } from "../../shared/conversations.ts";
import { api, type ConversationRow } from "../api.ts";
import { Dialog, Field } from "./Dialog.tsx";

export function ConversationDialog({ taskId, conversation, onClose }: { taskId: string; conversation: ConversationRow; onClose: () => void }) {
  const claude = conversation.type === "claude" ? conversation : null;
  //A name that follows Claude's title shows as empty, with that title as placeholder
  const [name, setName] = useState(claude?.nameFromClaude ? "" : conversation.name);
  const [permissionMode, setPermissionMode] = useState(claude?.permissionMode ?? "");
  const [model, setModel] = useState(claude?.model ?? "");

  async function save() {
    //Only send what changed, so an unchanged setting doesn't touch the running Claude Code
    await api.updateConversation({
      taskId,
      convId: conversation.id,
      ...(name !== (claude?.nameFromClaude ? "" : conversation.name) ? { name } : {}),
      ...(claude && permissionMode !== claude.permissionMode ? { permissionMode } : {}),
      ...(claude && model !== claude.model ? { model } : {})
    });
  }

  return (
    <Dialog title={`Settings of '${conversation.name}'`} okLabel="Save" onClose={onClose} onSubmit={save}>
      <Field label="Name">
        {claude
          ? <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder={`${conversation.name} (Claude's title)`} autoFocus />
          : <input type="text" value={name} onChange={e => setName(e.target.value)} required autoFocus />}
      </Field>
      {claude && <div className="hint">Leave the name empty to use Claude's title for the conversation.</div>}
      {claude && <>
        <PermissionModeField value={permissionMode} onChange={setPermissionMode} />
        <ModelField value={model} onChange={setModel} />
        {claude.canStop && <div className="hint">Claude is working: the new permission mode and model apply right away. Requests that are already waiting for you stay open.</div>}
      </>}
    </Dialog>
  );
}

export function PermissionModeField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field label="Permission mode">
      <select value={value} onChange={e => onChange(e.target.value)}>
        <option value="">(default)</option>
        {permissionModes.map(mode => <option key={mode} value={mode}>{mode}</option>)}
        {value && !permissionModes.includes(value) && <option value={value}>{value}</option>}
      </select>
    </Field>
  );
}

export function ModelField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field label="Model">
      <select value={value} onChange={e => onChange(e.target.value)}>
        <option value="">(default)</option>
        {models.map(([model, title]) => <option key={model} value={model}>{title}</option>)}
        {value && !models.some(([model]) => model === value) && <option value={value}>{value}</option>}
      </select>
    </Field>
  );
}
