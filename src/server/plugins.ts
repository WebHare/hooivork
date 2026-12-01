/* Plugins add knowledge about a specific environment to Hooivork, so the core doesn't need it. See doc/plugins.md.

   For now a plugin can only add working folder types: ways to point a task at a folder other than by its path
   (eg. "the WebHare module named X", which keeps working when that module moves). */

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

export interface Plugin {
  name: string;
  workFolderTypes?: WorkFolderType[];
}

/** What a plugin module exports */
export interface PluginModule {
  createPlugin(settings: Record<string, unknown>): Plugin | Promise<Plugin>;
}

/** The plugins that exist. They're only loaded when config.yml lists them under `plugins` */
const available: Record<string, () => Promise<PluginModule>> = {
  webhare: () => import("../plugins/webhare/index.ts")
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
