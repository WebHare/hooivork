/* The folders of a workspace as the UI lists them: its folders (the primary one first) and the work locations Claude
   listed for a conversation (see worklocations.ts). A folder that can't be resolved is listed with its error. A folder that isn't a git checkout but has checkouts
   directly inside it is replaced by those.  Used by the API, and by
   git.ts to check which folders it may look into. See "Folders" in doc/ui.md */

import { readdir, stat } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describeWorkFolder, getWorkspace, readState, resolveWorkFolder } from "./state.ts";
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

/** The checkouts directly inside a folder (one level deep, not in hidden folders), sorted by name */
async function checkoutsInside(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const entry of entries.filter(e => e.isDirectory() && !e.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name)))
    if (await isCheckout(path.join(folder, entry.name)))
      found.push(path.join(folder, entry.name));
  return found;
}

/** The folders of a workspace, with the work locations of one conversation, or of all its conversations without */
export async function listFolders(workspaceId: string, convId?: string): Promise<FolderRow[]> {
  const workspace = getWorkspace(await readState(), workspaceId);
  const rows: FolderRow[] = [];
  for (const [index, folder] of workspace.folders.entries()) {
    const kind = index === 0 ? "primary" : "folder";
    const title = describeWorkFolder(folder);
    try {
      const resolved = await resolveWorkFolder(folder);
      //A folder that isn't a checkout itself but holds checkouts (eg. a folder of modules) lists those instead
      const checkout = await isCheckout(resolved);
      const inside = checkout ? [] : await checkoutsInside(resolved);
      if (inside.length) {
        for (const sub of inside)
          if (!rows.some(row => row.id === sub))
            rows.push({ id: sub, path: shortenHome(sub), title: `${title} / ${path.basename(sub)}`, kind, error: "", checkout: true });
      } else if (!rows.some(row => row.id === resolved))
        rows.push({ id: resolved, path: shortenHome(resolved), title, kind, error: "", checkout });
    } catch (e) {
      rows.push({ id: `${folder.type}:${folder.value}`, path: `${folder.type}:${folder.value}`, title, kind, error: (e as Error).message, checkout: false });
    }
  }
  for (const location of await listWorkLocations(workspaceId, convId)) {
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
