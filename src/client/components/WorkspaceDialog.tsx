/* A workspace's properties: its title, its Claude account (only with more than one) and its folders. Also used to add
   a workspace. Nothing is stored until OK. See "Workspaces" in doc/ui.md */

import { useEffect, useState } from "react";
import { api, type FolderInfo, type WorkFolderTypeInfo } from "../api.ts";
import { Dialog, Field } from "./Dialog.tsx";
import { AddFolder } from "./AddFolder.tsx";
import { AccountSelect } from "./AccountSelect.tsx";
import { useSettings } from "../settings.ts";
import { defaultAccountId } from "../../shared/settings.ts";

/** A new workspace's title and folders to start the dialog with */
export interface NewWorkspacePrefill {
  title: string;
  folders: Array<{ type: string; value: string }>;
}

/** `workspaceId` empty: add a new workspace, and call `onAdded` with its id. `prefill`: fill in a new workspace's title and
    folders (eg. from the welcome page) */
export function WorkspaceDialog({ workspaceId, prefill, onClose, onAdded }: { workspaceId: string; prefill?: NewWorkspacePrefill; onClose: () => void; onAdded?: (workspaceId: string) => void }) {
  const [loaded, setLoaded] = useState(!workspaceId && !prefill);
  const [title, setTitle] = useState("");
  const [account, setAccount] = useState(defaultAccountId);
  const settings = useSettings();
  /** The primary folder first, with what they resolve to */
  const [folders, setFolders] = useState<FolderInfo[]>([]);
  const [types, setTypes] = useState<WorkFolderTypeInfo[]>([]);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    let stopped = false;
    Promise.all([
      workspaceId ? api.getWorkspace({ workspaceId }) : null,
      api.getWorkFolderTypes(),
      !workspaceId && prefill ? api.resolveFolders({ folders: prefill.folders }) : null
    ]).then(([workspace, loadedTypes, prefilledFolders]) => {
      if (stopped)
        return;
      setTypes(loadedTypes);
      if (workspace) {
        setTitle(workspace.title);
        setAccount(workspace.account);
        setFolders(workspace.folders);
      } else if (prefill && prefilledFolders) {
        setTitle(prefill.title);
        setFolders(prefilledFolders);
      }
      setLoaded(true);
    }, (e: Error) => !stopped && setLoadError(e.message));
    return () => {
      stopped = true;
    };
    //prefill is only read when the dialog opens
  }, [workspaceId]);

  const dialogTitle = workspaceId ? "Workspace properties" : "New workspace";
  if (loadError)
    return <Dialog title={dialogTitle} onSubmit={async () => { }} onClose={onClose}><div className="error">{loadError}</div></Dialog>;
  if (!loaded)
    return null;

  /** Only with other accounts than the default one (or a workspace that has another one) */
  const showAccount = settings.accounts.length > 0 || account !== defaultAccountId;

  async function submit() {
    const chosen = folders.map(f => ({ type: f.type, value: f.value }));
    //Without the selector the account stays as it is
    const chosenAccount = showAccount ? { account } : {};
    if (workspaceId)
      await api.updateWorkspace({ workspaceId, title, folders: chosen, ...chosenAccount });
    else
      onAdded?.(await api.addWorkspace({ title, folders: chosen, ...chosenAccount }));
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
    <Dialog title={dialogTitle} okLabel={workspaceId ? "OK" : "Add"} onClose={onClose} onSubmit={submit}>
      <Field label="Title">
        <input type="text" value={title} onChange={e => setTitle(e.target.value)} required autoFocus={Boolean(workspaceId)} />
      </Field>
      {showAccount && <div className="field">
        <label className="field__label" htmlFor="workspace-account">Claude account</label>
        <AccountSelect id="workspace-account" value={account} onChange={setAccount} />
        <div className="hint">
          New conversations in this workspace run with this account: its login, usage limits, settings, skills and
          MCP servers. Conversations that already exist stay with the account they started with, because their history
          is in that account's folder.
        </div>
      </div>}
      <div className="field">
        <span className="field__label">Folders</span>
        <div className="hint">
          Conversations and terminals start in the primary folder. Claude may also work in the other folders, and
          follows the CLAUDE.md files in them.
        </div>
        <WorkspaceFolders folders={folders} types={types} onChange={setFolders} onAdd={addFolder} />
      </div>
    </Dialog>
  );
}

/** The folders of a workspace: make one primary, remove one, add one */
function WorkspaceFolders({ folders, types, onChange, onAdd }: {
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
