/* The settings of a conversation: its name. The permission mode and model of a Claude conversation are in the footer
   below the message box (App.tsx), which uses the pulldowns below */

import { useState, type ReactElement } from "react";
import { models, permissionModes } from "../../shared/conversations.ts";
import { api, type ConversationRow } from "../api.ts";
import { Dialog, Field } from "./Dialog.tsx";

export function ConversationDialog({ workspaceId, conversation, onClose }: { workspaceId: string; conversation: ConversationRow; onClose: () => void }) {
  //A name that follows Claude's title shows as empty, with that title as placeholder
  const initialName = conversation.nameFromClaude ? "" : conversation.name;
  const [name, setName] = useState(initialName);

  async function save() {
    if (name !== initialName && !conversation.archived)
      await api.updateConversation({ workspaceId, convId: conversation.id, name });
  }

  return (
    <Dialog title={`Settings of '${conversation.name}'`} okLabel="Save" onClose={onClose} onSubmit={save}>
      <Field label="Name">
        <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder={`${conversation.name} (Claude's title)`} readOnly={Boolean(conversation.archived)} autoFocus />
      </Field>
      {conversation.archived
        ? <div className="hint">{conversation.workspaceArchived ? "This workspace is archived, and read-only. Unarchive the workspace to change it." : "This conversation is archived, and read-only. Unarchive it to change it."}</div>
        : <div className="hint">Leave the name empty to use Claude's title for the conversation.</div>}
    </Dialog>
  );
}

type SelectProps = {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Show only the chosen option's text, with the pulldown invisible over it (the line below the message box) */
  plain?: boolean;
};

/** A pulldown that shows as plain text: `label` (the chosen option's), with the pulldown itself invisible over it,
    so a click or tap anywhere on the text opens it. That keeps the text small on a phone too, where a pulldown's
    own text can't be below 16px without iOS zooming in on it */
function plainSelect(label: string, select: ReactElement) {
  return (
    <label className="pick">
      <span className="pick__label">{label}</span>
      {select}
    </label>
  );
}

/** The permission mode pulldown, "" being Claude Code's default */
export function PermissionModeSelect({ value, onChange, disabled, plain }: SelectProps) {
  const select = (
    <select value={value} onChange={e => onChange(e.target.value)} disabled={disabled} title="Permission mode" aria-label="Permission mode">
      <option value="">(default mode)</option>
      {permissionModes.map(mode => <option key={mode} value={mode}>{mode}</option>)}
      {value && !permissionModes.includes(value) && <option value={value}>{value}</option>}
    </select>
  );
  return plain ? plainSelect(value || "default mode", select) : select;
}

/** The model pulldown, "" being Claude Code's default */
export function ModelSelect({ value, onChange, disabled, plain }: SelectProps) {
  const select = (
    <select value={value} onChange={e => onChange(e.target.value)} disabled={disabled} title="Model" aria-label="Model">
      <option value="">(default model)</option>
      {models.map(([model, title]) => <option key={model} value={model}>{title}</option>)}
      {value && !models.some(([model]) => model === value) && <option value={value}>{value}</option>}
    </select>
  );
  return plain ? plainSelect(value ? models.find(([model]) => model === value)?.[1] ?? value : "default model", select) : select;
}

/** The defaults for new conversations, as remembered in this browser. A remembered value that can no longer be
    chosen (eg. a model that was dropped from the list) falls back to Claude Code's default */
export type NewConversationDefaults = { permissionMode: string; model: string };

export function validDefaults({ permissionMode, model }: NewConversationDefaults): NewConversationDefaults {
  return {
    permissionMode: permissionModes.includes(permissionMode) ? permissionMode : "",
    model: models.some(([known]) => known === model) ? model : ""
  };
}
