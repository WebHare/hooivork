/* Plugins add knowledge about a specific environment to Hooivork, so the core doesn't need it. See doc/plugins.md.

   A plugin can add working folder types: ways to point a workspace at a folder other than by its path (eg. "the WebHare
   module named X", which keeps working when that module moves). And it can add workspace actions: items in the
   context menu of a workspace (eg. "Open in VS Code"), and settings actions: buttons on its page in the Settings
   dialog (eg. "Reinstall the extension in VS Code"). It can add editors that files are opened in from the chat
   (Open in editor). And it can follow changes to a workspace's properties.

   Which plugins are enabled, and their settings, is stored in ~/.hooivork/plugins.yml and changed in the Settings
   dialog. A change applies right away: the enabled plugins are created again with their new settings. */

import { EventEmitter } from "node:events";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import * as path from "node:path";
import * as YAML from "yaml";
import { expandHome, paths, type Config } from "./config.ts";
import type { EditorInfo } from "../shared/editors.ts";

export interface WorkFolderType {
  /** Stored in workspaces.yml as workFolder.type. Plugins prefix it with their name, eg. "webhare:module" */
  type: string;
  /** Label of this type in the workspace dialog */
  title: string;
  /** How the workspace dialog asks for the value: not at all, as free text or as a choice from getOptions() */
  input: "none" | "text" | "select";
  /** Label of the value in the workspace dialog */
  valueTitle?: string;
  /** The choices for input "select" */
  getOptions?(): Promise<Array<{ value: string; title: string }>>;
  /** Groups the type under a heading in the folder picker, eg. "WebHare platform": the types of a group are its
      choices, as radio buttons below the heading, which is a choice of its own. A type without a group is a choice of
      its own */
  group?: { id: string; title: string };
  /** Called before a folder of this type is stored in a workspace for the first time (not for a folder the workspace
      has already), eg. to create what the folder points at. Throws to refuse the folder: then nothing is stored */
  prepare?(value: string): Promise<void>;
  /** The absolute path of the folder. Throws if it can't be resolved */
  resolve(value: string): Promise<string>;
  /** Short description for the workspace list. Must not be slow: it's called for every workspace */
  describe(value: string): string;
}

/** What a workspace action, or a plugin's workspaceChanged, gets to work with */
export interface WorkspaceContext {
  /** The workspace's id and title */
  workspaceId: string;
  title: string;
  /** The workspace's folders as absolute paths, the primary one first. Folders that can't be resolved are left out */
  folders: string[];
  /** A folder of the plugin's own in the workspace's folder (workspaces/<workspace id>/<plugin name>/), created before an
      action runs (for workspaceChanged it may not exist). Deleted with the workspace */
  dataDir: string;
}

export interface WorkspaceAction {
  /** Unique within the plugin. The UI knows it as "<plugin name>:<id>" */
  id: string;
  /** The label of the item in the workspace's context menu, eg. "Open in VS Code" */
  title: string;
  /** Also a button in the toolbar, while a workspace is selected */
  toolbar?: boolean;
  /** It does something on the screen of the computer Hooivork runs on, eg. opens a program there: only offered in a
      browser on that computer, not on another device (see "Remote access" in doc/settings.md) */
  local?: boolean;
  /** Do it. A thrown error is shown to the user */
  run(context: WorkspaceContext): Promise<void>;
}

/** A button on the plugin's page in the Settings dialog */
export interface SettingsAction {
  /** Unique within the plugin. The UI knows it as "<plugin name>:<id>" */
  id: string;
  /** The button's label, eg. "Reinstall the extension in VS Code" */
  title: string;
  /** Shown below the button, eg. when you'd need it */
  hint?: string;
  /** Do it. Returns a message shown below the button when it succeeded; a thrown error is shown instead */
  run(): Promise<string>;
}

/** An editor that files can be opened in from the chat (Open in editor). The browser opens its URL, which the
    operating system hands to the editor, so it only needs this description. See shared/editors.ts for the URLs */
export interface FileEditor extends Omit<EditorInfo, "id"> {
  /** Unique within the plugin. The UI (and the setting `editor`) knows it as "<plugin name>:<id>" */
  id: string;
}

export interface Plugin {
  name: string;
  workFolderTypes?: WorkFolderType[];
  workspaceActions?: WorkspaceAction[];
  settingsActions?: SettingsAction[];
  editors?: FileEditor[];
  /** Called after a workspace's properties (its title or folders) were changed, eg. to update a file made for it.
      An error it throws is logged; the change stands */
  workspaceChanged?(context: WorkspaceContext): Promise<void>;
}

/** A setting on a plugin's page in the Settings dialog. The dialog is built from this, so a plugin needs no code in
    the browser */
export interface PluginSettingField {
  /** The key in the plugin's settings */
  key: string;
  title: string;
  /** "text": a string. "command": a command with its arguments, stored as an array of strings and edited as one
      line (arguments with spaces in quotes). "checkbox": a boolean, with `title` as the checkbox's label. "yaml": a
      YAML document of several lines (a mapping, see shared/settingsyaml.ts), stored as its text: the Settings dialog
      doesn't save it while it isn't valid */
  type: "text" | "command" | "checkbox" | "yaml";
  /** "checkbox": its value while the setting isn't stored */
  default?: boolean;
  /** Shown below the field, eg. what happens when it is empty */
  hint?: string;
  placeholder?: string;
}

/** What a plugin module exports */
export interface PluginModule {
  /** Its name in the Plugins list, eg. "WebHare" */
  title: string;
  /** One line on what it adds */
  description: string;
  /** Its settings, shown on a page of its own in the Settings dialog (titled `title`) while it is enabled */
  settingFields?: PluginSettingField[];
  /** Create the plugin with its settings. Throws if the settings are unusable: the error is shown with the plugin */
  createPlugin(settings: Record<string, unknown>): Plugin | Promise<Plugin>;
}

/** The plugins that exist. They're only created when they're enabled */
const available: Record<string, () => Promise<PluginModule>> = {
  webhare: () => import("../plugins/webhare/index.ts"),
  vscode: () => import("../plugins/vscode/index.ts"),
  nova: () => import("../plugins/nova/index.ts")
};

/** What plugins.yml holds for a plugin */
interface StoredPlugin {
  enabled?: boolean;
  settings?: Record<string, unknown>;
}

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

let stored: Record<string, StoredPlugin> = {};
let loaded: Plugin[] = [];
/** Why an enabled plugin couldn't be created, by name */
let loadErrors = new Map<string, string>();
let workFolderTypes = new Map<string, WorkFolderType>([[folderType.type, folderType]]);
let workspaceActions = new Map<string, { plugin: string; action: WorkspaceAction }>();
let settingsActions = new Map<string, { plugin: string; action: SettingsAction }>();
let editors = new Map<string, { plugin: string; editor: FileEditor }>();

/** Emits "changed" after plugins were enabled, disabled or got other settings */
export const pluginEvents = new EventEmitter;

/** plugins.yml, or when it doesn't exist yet the plugins in config.yml (where they used to be configured): those
    are enabled, with the settings they have there */
async function readStored(config?: Config): Promise<Record<string, StoredPlugin>> {
  try {
    const parsed = YAML.parse(await readFile(paths.plugins, "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? parsed as Record<string, StoredPlugin> : {};
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error(`Cannot read ${paths.plugins}: ${(e as Error).message}`);
  }
  return Object.fromEntries(Object.entries(config?.plugins ?? {}).map(([name, settings]) => [name, { enabled: true, settings: settings ?? {} }]));
}

/** Create the enabled plugins again from `stored` */
async function apply() {
  const newLoaded: Plugin[] = [];
  const newErrors = new Map<string, string>();
  const newTypes = new Map<string, WorkFolderType>([[folderType.type, folderType]]);
  const newActions = new Map<string, { plugin: string; action: WorkspaceAction }>();
  const newSettingsActions = new Map<string, { plugin: string; action: SettingsAction }>();
  const newEditors = new Map<string, { plugin: string; editor: FileEditor }>();
  for (const [name, plugin] of Object.entries(stored)) {
    if (!plugin?.enabled)
      continue;
    const load = available[name];
    if (!load) {
      console.error(`Unknown plugin '${name}' in ${paths.plugins}, ignoring it`);
      continue;
    }
    try {
      const created = await (await load()).createPlugin(plugin.settings ?? {});
      newLoaded.push(created);
      for (const type of created.workFolderTypes ?? [])
        newTypes.set(type.type, type);
      for (const action of created.workspaceActions ?? [])
        newActions.set(`${name}:${action.id}`, { plugin: name, action });
      for (const action of created.settingsActions ?? [])
        newSettingsActions.set(`${name}:${action.id}`, { plugin: name, action });
      for (const editor of created.editors ?? [])
        newEditors.set(`${name}:${editor.id}`, { plugin: name, editor });
    } catch (e) {
      console.error(`Cannot load plugin '${name}': ${(e as Error).message}`);
      newErrors.set(name, (e as Error).message);
    }
  }
  //Swapped in at once, so nothing sees half of the plugins
  loaded = newLoaded;
  loadErrors = newErrors;
  workFolderTypes = newTypes;
  workspaceActions = newActions;
  settingsActions = newSettingsActions;
  editors = newEditors;
}

/** Load the enabled plugins at startup */
export async function loadPlugins(config: Config) {
  stored = await readStored(config);
  await apply();
}

let queue: Promise<unknown> = Promise.resolve();

/** Enable or disable a plugin, or change its settings (replacing all of them). Applies right away */
export function updatePlugin(name: string, change: { enabled?: boolean; settings?: Record<string, unknown> }): Promise<void> {
  if (typeof name !== "string" || !Object.hasOwn(available, name))
    return Promise.reject(new Error(`Unknown plugin '${name}'`));
  if (change.settings !== undefined && (typeof change.settings !== "object" || change.settings === null || Array.isArray(change.settings)))
    return Promise.reject(new Error("Invalid plugin settings"));
  const run = queue.then(async () => {
    const next = { ...stored, [name]: { ...stored[name] } };
    if (change.enabled !== undefined)
      next[name].enabled = Boolean(change.enabled);
    if (change.settings !== undefined)
      next[name].settings = change.settings;
    await mkdir(path.dirname(paths.plugins), { recursive: true });
    const tmp = paths.plugins + ".tmp";
    await writeFile(tmp, YAML.stringify(next));
    await rename(tmp, paths.plugins); //atomic replace
    stored = next;
    await apply();
    pluginEvents.emit("changed");
  });
  queue = run.catch(() => { });
  return run;
}

/** Every plugin that exists, for the Settings dialog: whether it's enabled, its settings, and the workspace and
    settings actions and editors it adds while it is loaded */
export async function listPlugins() {
  return await Promise.all(Object.entries(available).map(async ([name, load]) => {
    const module = await load();
    const enabled = Boolean(stored[name]?.enabled);
    return {
      name,
      title: module.title,
      description: module.description,
      enabled,
      /** Why it couldn't be created with its settings */
      error: loadErrors.get(name) ?? "",
      settings: stored[name]?.settings ?? {},
      settingFields: module.settingFields ?? [],
      workspaceActions: [...workspaceActions].filter(([, a]) => a.plugin === name).map(([id, { action }]) => ({ id, title: action.title, toolbar: Boolean(action.toolbar), local: Boolean(action.local) })),
      settingsActions: [...settingsActions].filter(([, a]) => a.plugin === name).map(([id, { action }]) => ({ id, title: action.title, hint: action.hint ?? "" })),
      editors: [...editors].filter(([, e]) => e.plugin === name).map(([id, { editor }]): EditorInfo => ({ id, title: editor.title, url: editor.url, lineUrl: editor.lineUrl }))
    };
  }));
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

/** A workspace action and the name of its plugin. Throws if it doesn't exist (anymore) */
export function getWorkspaceAction(id: string): { plugin: string; action: WorkspaceAction } {
  const found = typeof id === "string" ? workspaceActions.get(id) : undefined;
  if (!found)
    throw new Error(`Unknown workspace action '${id}' (is its plugin enabled?)`);
  return found;
}

/** A settings action and the name of its plugin. Throws if it doesn't exist (anymore) */
export function getSettingsAction(id: string): { plugin: string; action: SettingsAction } {
  const found = typeof id === "string" ? settingsActions.get(id) : undefined;
  if (!found)
    throw new Error(`Unknown settings action '${id}' (is its plugin enabled?)`);
  return found;
}
