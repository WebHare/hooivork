/* Plugins add knowledge about a specific environment to Hooivork, so the core doesn't need it. See doc/plugins.md.

   A plugin can add working folder types: ways to point a task at a folder other than by its path (eg. "the WebHare
   module named X", which keeps working when that module moves). And it can add workspace actions: items in the
   context menu of a workspace (eg. "Open in VS Code"). */

import * as path from "node:path";
import { expandHome, type Config } from "./config.ts";

export interface WorkFolderType {
  /** Stored in workspaces.yml as workFolder.type. Plugins prefix it with their name, eg. "webhare:module" */
  type: string;
  /** Label of this type in the task dialog */
  title: string;
  /** How the task dialog asks for the value: not at all, as free text or as a choice from getOptions() */
  input: "none" | "text" | "select";
  /** Label of the value in the task dialog */
  valueTitle?: string;
  /** The choices for input "select" */
  getOptions?(): Promise<Array<{ value: string; title: string }>>;
  /** The absolute path of the folder. Throws if it can't be resolved */
  resolve(value: string): Promise<string>;
  /** Short description for the task list. Must not be slow: it's called for every task */
  describe(value: string): string;
}

/** What a workspace action gets to work with */
export interface WorkspaceActionContext {
  /** The task's id and title */
  taskId: string;
  title: string;
  /** The task's folders as absolute paths, the primary one first. Folders that can't be resolved are left out */
  folders: string[];
  /** A folder of the plugin's own in the task's folder (workspaces/<task id>/<plugin name>/), created before the
      action runs. Deleted with the task */
  dataDir: string;
}

export interface WorkspaceAction {
  /** Unique within the plugin. The UI knows it as "<plugin name>:<id>" */
  id: string;
  /** The label of the item in the workspace's context menu, eg. "Open in VS Code" */
  title: string;
  /** Do it. A thrown error is shown to the user */
  run(context: WorkspaceActionContext): Promise<void>;
}

export interface Plugin {
  name: string;
  workFolderTypes?: WorkFolderType[];
  workspaceActions?: WorkspaceAction[];
}

/** What a plugin module exports */
export interface PluginModule {
  createPlugin(settings: Record<string, unknown>): Plugin | Promise<Plugin>;
}

/** The plugins that exist. They're only loaded when config.yml lists them under `plugins` */
const available: Record<string, () => Promise<PluginModule>> = {
  webhare: () => import("../plugins/webhare/index.ts"),
  vscode: () => import("../plugins/vscode/index.ts")
};

/** A plain folder, the one working folder type the core has itself */
const folderType: WorkFolderType = {
  type: "folder",
  title: "Folder",
  input: "text",
  valueTitle: "Folder",
  resolve: async value => {
    if (!value.trim())
      throw new Error("No folder specified");
    return path.resolve(expandHome(value.trim())); //normalized, so the same folder is always the same path
  },
  describe: value => value
};

const workFolderTypes = new Map<string, WorkFolderType>([[folderType.type, folderType]]);
const loaded: Plugin[] = [];
const workspaceActions = new Map<string, { plugin: string; action: WorkspaceAction }>();

export async function loadPlugins(config: Config) {
  for (const [name, settings] of Object.entries(config.plugins)) {
    const load = available[name];
    if (!load) {
      console.error(`Unknown plugin '${name}' in the configuration, ignoring it`);
      continue;
    }
    try {
      const plugin = await (await load()).createPlugin(settings ?? {});
      loaded.push(plugin);
      for (const type of plugin.workFolderTypes ?? [])
        workFolderTypes.set(type.type, type);
      for (const action of plugin.workspaceActions ?? [])
        workspaceActions.set(`${name}:${action.id}`, { plugin: name, action });
    } catch (e) {
      console.error(`Cannot load plugin '${name}': ${(e as Error).message}`);
    }
  }
}

export function getLoadedPlugins(): readonly Plugin[] {
  return loaded;
}

export function getWorkFolderTypes(): WorkFolderType[] {
  return [...workFolderTypes.values()];
}

/** The type of a working folder. Throws if its plugin isn't loaded (anymore) */
export function getWorkFolderType(type: string): WorkFolderType {
  const found = workFolderTypes.get(type);
  if (!found)
    throw new Error(`Unknown working folder type '${type}' (is its plugin enabled?)`);
  return found;
}

/** The workspace actions of the loaded plugins, by "<plugin name>:<action id>" */
export function getWorkspaceActions(): Array<{ id: string; title: string }> {
  return [...workspaceActions].map(([id, { action }]) => ({ id, title: action.title }));
}

/** A workspace action and the name of its plugin. Throws if it doesn't exist (anymore) */
export function getWorkspaceAction(id: string): { plugin: string; action: WorkspaceAction } {
  const found = typeof id === "string" ? workspaceActions.get(id) : undefined;
  if (!found)
    throw new Error(`Unknown workspace action '${id}' (is its plugin enabled?)`);
  return found;
}
