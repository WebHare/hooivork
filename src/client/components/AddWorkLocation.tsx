/* The dialog behind "Add folder…" in the folder list: pick a git checkout (with the folder picker of the workspace's
   folders) to list as a work location of the conversation. See "Work locations" in doc/ui.md */

import { useEffect, useState } from "react";
import { api, type WorkFolderTypeInfo } from "../api.ts";
import { AddFolder } from "./AddFolder.tsx";
import { Dialog } from "./Dialog.tsx";

export function AddWorkLocation({ workspaceId, convId, onClose }: { workspaceId: string; convId: string; onClose: () => void }) {
  const [types, setTypes] = useState<WorkFolderTypeInfo[] | null>(null);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    let stopped = false;
    api.getWorkFolderTypes().then(list => !stopped && setTypes(list), (e: Error) => !stopped && setLoadError(e.message));
    return () => {
      stopped = true;
    };
  }, []);

  /** Throws (shown in the picker) if the folder isn't a git checkout */
  async function add(folder: { path: string; error: string }) {
    if (folder.error)
      throw new Error(folder.error);
    await api.addWorkLocation({ workspaceId, convId, folder: folder.path });
    onClose();
  }

  if (!types && !loadError)
    return null;
  return (
    <Dialog title="Add folder" okLabel="Close" onSubmit={async () => { }} onClose={onClose}>
      <div className="hint">
        Pick a git checkout, eg. a git worktree, to show in this conversation's folders. Its folder isn't changed.
      </div>
      {loadError ? <div className="error">{loadError}</div> : <AddFolder types={types!} canCancel onAdd={add} onCancel={onClose} />}
    </Dialog>
  );
}
