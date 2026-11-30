/* Choosing a folder for a workspace: a plain folder, or a way to find one that a plugin adds (eg. "WebHare module",
   see server/plugins.ts). The ways come from the backend: api.getWorkFolderTypes() */

import { useState } from "react";
import type { WorkFolderTypeInfo } from "../api.ts";

export interface WorkFolderChoice {
  type: string;
  value: string;
}

export function WorkFolderPicker({ types, onChange }: {
  types: WorkFolderTypeInfo[];
  /** Called with the chosen folder whenever the choice changes */
  onChange: (folder: WorkFolderChoice) => void;
}) {
  const [type, setType] = useState(types[0]?.type ?? "folder");
  /** The value entered per type, so switching types doesn't lose it */
  const [values, setValues] = useState<Record<string, string>>({});
  const current = types.find(t => t.type === type);

  function change(newType: string, newValues: Record<string, string>) {
    setType(newType);
    setValues(newValues);
    onChange({ type: newType, value: newValues[newType] ?? "" });
  }

  return (
    <div className="workfolderpicker">
      {types.length > 1 && types.map(t => (
        <label key={t.type} className="radio">
          <input type="radio" name="workfoldertype" checked={t.type === type} onChange={() => change(t.type, values)} />
          {t.title}
        </label>
      ))}
      {current?.error && <div className="error">{current.error}</div>}
      {current?.input === "text" &&
        <input type="text" aria-label={current.valueTitle} placeholder={current.valueTitle} value={values[type] ?? ""} autoFocus
          onChange={e => change(type, { ...values, [type]: e.target.value })} />}
      {current?.input === "select" &&
        <select aria-label={current.valueTitle} value={values[type] ?? ""} onChange={e => change(type, { ...values, [type]: e.target.value })}>
          <option value="">({current.valueTitle})</option>
          {current.options.map(o => <option key={o.value} value={o.value}>{o.title}</option>)}
        </select>}
    </div>
  );
}
