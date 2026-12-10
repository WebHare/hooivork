/* The folder, commit and changed file that were selected last in each workspace, remembered in this browser (see
   storedstate.ts), so selecting a workspace again selects them */

import { readStoredJSON, storeJSON } from "./storedstate.ts";

export interface SelectedFolder {
  /** The folder's id (see FolderRow in folders.ts), "" for none */
  folder: string;
  /** The entry of the commit list selected in that folder: "unstaged", "staged" or a commit's id, "" for none (the
      first entry is shown then) */
  commit: string;
  /** The changed file of that folder's selected entry, relative to it, "" for none */
  file: string;
}

const key = "selectedFolders";
const none: SelectedFolder = { folder: "", commit: "", file: "" };

/** The folder and file last selected in a workspace */
export function getSelectedFolder(workspaceId: string): SelectedFolder {
  const map = readStoredJSON(key);
  const entry = map && typeof map === "object" ? (map as Record<string, unknown>)[workspaceId] : undefined;
  if (!entry || typeof entry !== "object")
    return none;
  const { folder, commit, file } = entry as Partial<SelectedFolder>;
  return {
    folder: typeof folder === "string" ? folder : "",
    commit: typeof commit === "string" ? commit : "",
    file: typeof file === "string" ? file : ""
  };
}

/** Remember the folder and file selected in a workspace. Storage that isn't available is skipped */
export function rememberSelectedFolder(workspaceId: string, selected: SelectedFolder) {
  try {
    const stored = readStoredJSON(key);
    const map: Record<string, SelectedFolder> = stored && typeof stored === "object" && !Array.isArray(stored) ? stored as Record<string, SelectedFolder> : {};
    const current = map[workspaceId];
    if (current?.folder !== selected.folder || current?.commit !== selected.commit || current?.file !== selected.file) {
      map[workspaceId] = { folder: selected.folder, commit: selected.commit, file: selected.file };
      storeJSON(key, map);
    }
  } catch {
    //localStorage can be unavailable (eg. blocked site data): the selection just isn't remembered
  }
}
