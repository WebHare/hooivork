/* Choosing a folder for a workspace: a plain folder, or a way to find one that a plugin adds (eg. "WebHare module",
   see server/plugins.ts). The ways come from the backend: api.getWorkFolderTypes(). Types in a group (eg. the WebHare
   platform's) are shown as radio buttons below the group's heading */

import { Fragment, useState } from "react";
import type { WorkFolderTypeInfo } from "../api.ts";

export interface WorkFolderChoice {
  type: string;
  value: string;
}

/** A radio button of the picker: a type of its own, or a group's heading with the types in it */
interface TopChoice {
  key: string;
  title: string;
  types: WorkFolderTypeInfo[];
}

function topChoices(types: WorkFolderTypeInfo[]): TopChoice[] {
  const choices: TopChoice[] = [];
  for (const t of types) {
    const group = t.group ? choices.find(c => c.key === t.group) : undefined;
    if (group)
      group.types.push(t);
    else
      choices.push(t.group ? { key: t.group, title: t.groupTitle, types: [t] } : { key: t.type, title: t.title, types: [t] });
  }
  return choices;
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
  const choices = topChoices(types);
  const selectedKey = current?.group || current?.type;

  function change(newType: string, newValues: Record<string, string>) {
    setType(newType);
    setValues(newValues);
    onChange({ type: newType, value: newValues[newType] ?? "" });
  }

  /** The value and the error of a type, below its radio button */
  function renderInput(t: WorkFolderTypeInfo) {
    return <>
      {t.error && <div className="error">{t.error}</div>}
      {t.input === "text" &&
        <input type="text" aria-label={t.valueTitle} placeholder={t.valueTitle} value={values[t.type] ?? ""} autoFocus
          onChange={e => change(t.type, { ...values, [t.type]: e.target.value })} />}
      {t.input === "select" &&
        <select aria-label={t.valueTitle} value={values[t.type] ?? ""} onChange={e => change(t.type, { ...values, [t.type]: e.target.value })}>
          <option value="">({t.valueTitle})</option>
          {t.options.map(o => <option key={o.value} value={o.value}>{o.title}</option>)}
        </select>}
    </>;
  }

  return (
    <div className="workfolderpicker">
      {choices.map(choice => {
        const selected = choice.key === selectedKey;
        return <Fragment key={choice.key}>
          {choices.length > 1 && <label className="radio">
            <input type="radio" name="workfoldertype" checked={selected} onChange={() => change(choice.types[0].type, values)} />
            {choice.title}
          </label>}
          {selected && choice.types.length > 1 &&
            <div className="workfolderpicker__sub">
              {choice.types.map(t => <Fragment key={t.type}>
                <label className="radio">
                  <input type="radio" name="workfoldersubtype" checked={t.type === type} onChange={() => change(t.type, values)} />
                  {t.title}
                </label>
                {t.type === type && renderInput(t)}
              </Fragment>)}
            </div>}
          {selected && choice.types.length === 1 && current && renderInput(current)}
        </Fragment>;
      })}
    </div>
  );
}
