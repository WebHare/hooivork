/* The work locations of a workspace (see worklocations.ts): the git checkouts Claude listed for its work, shown in the
   workspace's properties. Removing one applies at once, not at OK. See "Work locations" in doc/ui.md */

import { useEffect, useState } from "react";
import { api, type WorkFolderTypeInfo, type WorkLocationInfo } from "../api.ts";
import { AddFolder } from "./AddFolder.tsx";

/** `types`: the folder types to add a location with (the picker's choices) */
export function WorkLocations({ taskId, types, refresh }: { taskId: string; types: WorkFolderTypeInfo[]; refresh: number }) {
  const [adding, setAdding] = useState(false);
  /** null until loaded */
  const [locations, setLocations] = useState<WorkLocationInfo[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stopped = false;
    api.listWorkLocations({ taskId }).then(list => {
      if (!stopped) {
        setLocations(list);
        setError("");
      }
    }, (e: Error) => !stopped && setError(e.message));
    return () => {
      stopped = true;
    };
  }, [taskId, refresh]);

  /** The list is fetched again when the backend reports the change (refresh) */
  async function remove(location: WorkLocationInfo) {
    try {
      await api.removeWorkLocation({ taskId, location: location.path });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  /** Lists the checkout of a folder picked by hand. Throws (shown in the picker) if it isn't a git checkout */
  async function add(folder: { path: string; error: string }) {
    if (folder.error)
      throw new Error(folder.error);
    await api.addWorkLocation({ taskId, folder: folder.path });
    setAdding(false);
  }

  return (
    <div className="field">
      <span className="field__label">Work locations</span>
      <div className="hint">
        Git checkouts Claude made for this workspace's work, eg. git worktrees. Claude lists one when it creates it.
        Removing one only forgets it: its folder is kept.
      </div>
      {error && <div className="error">{error}</div>}
      {locations && !locations.length && <div className="hint">None yet.</div>}
      {adding
        ? <AddFolder types={types} canCancel onAdd={add} onCancel={() => setAdding(false)} />
        : <div><button type="button" onClick={() => setAdding(true)}>Add…</button></div>}
      {locations && locations.length > 0 && <ul className="workspace__folders">
        {locations.map(location => (
          <li key={location.path} className="workspace__folder">
            <div className="workspace__folderinfo">
              <div>{location.branch || "Detached HEAD"}</div>
              {location.missing ? <div className="error">The folder is gone</div> : <div className="hint">{location.path}</div>}
            </div>
            <button type="button" onClick={() => void remove(location)}>Remove</button>
          </li>
        ))}
      </ul>}
    </div>
  );
}
