/* Which Hooivork workspace a VS Code window shows. No VS Code API here, so this can be tested with plain Node */

import * as path from "node:path";

/** The workspace whose .code-workspace file this is: Hooivork's VS Code plugin writes them as
    <data folder>/workspaces/<workspace id>/vscode/<name>.code-workspace (see doc/plugins.md) */
export function workspaceIdFromWorkspaceFile(file: string, homeDir: string): string | null {
  const relative = path.relative(path.join(homeDir, "workspaces"), file).split(path.sep);
  if (relative.length !== 3 || relative[1] !== "vscode" || !relative[2].endsWith(".code-workspace"))
    return null;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(relative[0]) ? relative[0] : null;
}

export interface WorkspaceFolders {
  id: string;
  title: string;
  /** The resolved paths of its folders, the primary one first. Unresolvable ones are "" */
  folders: string[];
}

/** The workspaces that fit the window's folders: those with exactly the same folders, or else those whose primary
    folder is one of the window's */
export function matchWorkspaces(workspaces: WorkspaceFolders[], windowFolders: string[]): WorkspaceFolders[] {
  const norm = (p: string) => path.resolve(p).replace(/\/+$/, "");
  const open = new Set(windowFolders.map(norm));
  const resolved = workspaces.map(t => ({ workspace: t, folders: t.folders.filter(Boolean).map(norm) }));
  const exact = resolved.filter(r => r.folders.length === open.size && r.folders.every(f => open.has(f)));
  if (exact.length)
    return exact.map(r => r.workspace);
  return resolved.filter(r => r.folders.length && open.has(r.folders[0])).map(r => r.workspace);
}
