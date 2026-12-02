/* A workspace's properties: its title, its folders and its work locations. Also used to add a workspace. Nothing
   is stored until OK, except the work locations, which apply at once. See "Workspaces" in doc/ui.md */

import { useEffect, useState } from "react";
import { api, type FolderInfo, type WorkFolderTypeInfo } from "../api.ts";
import { Dialog, Field } from "./Dialog.tsx";
import { WorkFolderPicker, type WorkFolderChoice } from "./WorkFolderPicker.tsx";
import { WorkLocations } from "./WorkLocations.tsx";

/** `taskId` empty: add a new workspace, and call `onAdded` with its id. `refresh` changes when the backend's state does */
export function TaskDialog({ taskId, refresh, onClose, onAdded }: { taskId: string; refresh?: number; onClose: () => void; onAdded?: (taskId: string) => void }) {
  const [loaded, setLoaded] = useState(!taskId);
  const [title, setTitle] = useState("");
  /** The primary folder first, with what they resolve to */
  const [folders, setFolders] = useState<FolderInfo[]>([]);
  const [types, setTypes] = useState<WorkFolderTypeInfo[]>([]);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    let stopped = false;
    Promise.all([taskId ? api.getTask({ taskId }) : null, api.getWorkFolderTypes()]).then(([task, loadedTypes]) => {
      if (stopped)
        return;
      setTypes(loadedTypes);
      if (task) {
        setTitle(task.title);
        setFolders(task.folders);
      }
      setLoaded(true);
    }, (e: Error) => !stopped && setLoadError(e.message));
    return () => {
      stopped = true;
    };
  }, [taskId]);

  const dialogTitle = taskId ? "Workspace properties" : "New workspace";
  if (loadError)
    return <Dialog title={dialogTitle} onSubmit={async () => { }} onClose={onClose}><div className="error">{loadError}</div></Dialog>;
  if (!loaded)
    return null;

  async function submit() {
    const chosen = folders.map(f => ({ type: f.type, value: f.value }));
    if (taskId)
      await api.updateTask({ taskId, title, folders: chosen });
    else
      onAdded?.(await api.addTask({ title, folders: chosen }));
  }

  /** Add a folder after the others. The first one also gives a new workspace its title */
  function addFolder(folder: FolderInfo) {
    if (folders.some(f => f.type === folder.type && f.value === folder.value))
      throw new Error(`The workspace already has ${folder.description}`);
    setFolders([...folders, folder]);
    if (!folders.length && !title.trim())
      setTitle(folder.path.split("/").filter(Boolean).pop() || folder.description);
  }

  return (
    <Dialog title={dialogTitle} okLabel={taskId ? "OK" : "Add"} onClose={onClose} onSubmit={submit}>
      <Field label="Title">
        <input type="text" value={title} onChange={e => setTitle(e.target.value)} required autoFocus={Boolean(taskId)} />
      </Field>
      <div className="field">
        <span className="field__label">Folders</span>
        <div className="hint">
          Conversations and terminals start in the primary folder. Claude may also work in the other folders, and
          follows the CLAUDE.md files in them.
        </div>
        <TaskFolders folders={folders} types={types} onChange={setFolders} onAdd={addFolder} />
      </div>
      {taskId && <WorkLocations taskId={taskId} refresh={refresh ?? 0} />}
    </Dialog>
  );
}

/** The folders of a workspace: make one primary, remove one, add one */
function TaskFolders({ folders, types, onChange, onAdd }: {
  folders: FolderInfo[];
  types: WorkFolderTypeInfo[];
  onChange: (folders: FolderInfo[]) => void;
  /** Throws if the folder can't be added */
  onAdd: (folder: FolderInfo) => void;
}) {
  const [adding, setAdding] = useState(!folders.length);

  return <>
    <ul className="workspace__folders">
      {folders.map((folder, index) => (
        <li key={`${folder.type}:${folder.value}`} className="workspace__folder">
          <div className="workspace__folderinfo">
            <div>{folder.description}{index === 0 && <span className="workspace__primary">Primary</span>}</div>
            {folder.error ? <div className="error">{folder.error}</div>
              : folder.path !== folder.description && <div className="hint">{folder.path}</div>}
          </div>
          {index > 0 && <>
            <button type="button" onClick={() => onChange([folder, ...folders.filter(f => f !== folder)])}>Make primary</button>
            <button type="button" onClick={() => onChange(folders.filter(f => f !== folder))}>Remove</button>
          </>}
        </li>
      ))}
    </ul>
    {adding
      ? <AddFolder types={types} canCancel={folders.length > 0} onCancel={() => setAdding(false)} onAdd={folder => {
        onAdd(folder);
        setAdding(false);
      }} />
      : <div><button type="button" onClick={() => setAdding(true)}>Add folder…</button></div>}
  </>;
}

/** The folder picker with an Add and a Cancel button. Not a form of its own: it is inside the dialog's form, so
    Enter adds the folder instead of submitting the dialog */
function AddFolder({ types, canCancel, onAdd, onCancel }: { types: WorkFolderTypeInfo[]; canCancel: boolean; onAdd: (folder: FolderInfo) => void; onCancel: () => void }) {
  const [folder, setFolder] = useState<WorkFolderChoice>({ type: types[0]?.type ?? "folder", value: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function add() {
    setBusy(true);
    setError("");
    try {
      const [resolved] = await api.resolveFolders({ folders: [folder] });
      onAdd(resolved);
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
