/* The folder picker with an Add and a Cancel button, for a workspace's folders and work locations. Not a form of its
   own: it goes inside the dialog's form, so Enter adds the folder instead of submitting the dialog */

import { useState } from "react";
import { api, type FolderInfo, type WorkFolderTypeInfo } from "../api.ts";
import { WorkFolderPicker, type WorkFolderChoice } from "./WorkFolderPicker.tsx";

export function AddFolder({ types, canCancel, onAdd, onCancel }: { types: WorkFolderTypeInfo[]; canCancel: boolean; onAdd: (folder: FolderInfo) => void | Promise<void>; onCancel: () => void }) {
  const [folder, setFolder] = useState<WorkFolderChoice>({ type: types[0]?.type ?? "folder", value: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function add() {
    setBusy(true);
    setError("");
    try {
      const [resolved] = await api.resolveFolders({ folders: [folder] });
      await onAdd(resolved);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  return (
    <div className="workspace__add" onKeyDown={e => {
      if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
        e.preventDefault();
        void add();
      } else if (e.key === "Escape" && canCancel) {
        e.preventDefault(); //don't close the dialog
        e.stopPropagation();
        onCancel();
      }
    }}>
      <WorkFolderPicker types={types} onChange={setFolder} />
      {error && <div className="error">{error}</div>}
      <div className="buttons buttons--right">
        {canCancel && <button type="button" onClick={onCancel}>Cancel</button>}
        <button type="button" disabled={busy} onClick={() => void add()}>Add folder</button>
      </div>
    </div>
  );
}

