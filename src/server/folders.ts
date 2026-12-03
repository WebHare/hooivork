/* The folders of a workspace as the UI lists them: its folders (the primary one first) and the work locations Claude
   listed for a conversation (see worklocations.ts). A folder that can't be resolved is listed with its error. Used by the API, and by
   git.ts to check which folders it may look into. See "Folders" in doc/ui.md */

import { stat } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describeWorkFolder, getTask, readState, resolveWorkFolder } from "./state.ts";
import { listWorkLocations } from "./worklocations.ts";

export interface FolderRow {
  /** The folder's absolute path, or for a folder that can't be resolved its type and value. Unique within the list */
  id: string;
  /** The id as shown: an absolute path in the user's home folder starts with `~` instead */
  path: string;
  /** What the folder is called: what its type says, or the name of a work location's folder */
  title: string;
  /** The primary folder, a folder of the workspace, or a work location Claude listed */
  kind: "primary" | "folder" | "worktree";
  /** Why it can't be used (it can't be resolved, or it is gone). "" if it can */
  error: string;
  /** The folder is a git checkout: it has a .git (a folder, or a file for a worktree) */
  checkout: boolean;
}

/** Replaces the home folder at the start of an absolute path with `~` */
export function shortenHome(folder: string, home = os.homedir()): string {
  if (!path.isAbsolute(folder) || !home || home === "/")
    return folder;
  if (folder === home)
    return "~";
  return folder.startsWith(home + "/") ? "~" + folder.slice(home.length) : folder;
}

/** A folder is a checkout when it has a .git: its own top folder, not one inside another checkout */
async function isCheckout(folder: string): Promise<boolean> {
  return await stat(path.join(folder, ".git")).then(() => true, () => false);
}

/** The folders of a workspace, with the work locations of one conversation, or of all its conversations without */
export async function listFolders(taskId: string, convId?: string): Promise<FolderRow[]> {
  const task = getTask(await readState(), taskId);
  const rows: FolderRow[] = [];
  for (const [index, folder] of task.folders.entries()) {
    const kind = index === 0 ? "primary" : "folder";
    const title = describeWorkFolder(folder);
    try {
      const resolved = await resolveWorkFolder(folder);
      if (!rows.some(row => row.id === resolved))
        rows.push({ id: resolved, path: shortenHome(resolved), title, kind, error: "", checkout: await isCheckout(resolved) });
    } catch (e) {
      rows.push({ id: `${folder.type}:${folder.value}`, path: `${folder.type}:${folder.value}`, title, kind, error: (e as Error).message, checkout: false });
    }
  }
  for (const location of await listWorkLocations(taskId, convId)) {
    if (rows.some(row => row.id === location.path))
      continue;
    rows.push({
      id: location.path,
      path: shortenHome(location.path),
      title: path.basename(location.path),
      kind: "worktree",
      error: location.missing ? "The folder is gone" : "",
      checkout: !location.missing && await isCheckout(location.path)
    });
  }
  return rows;
}
