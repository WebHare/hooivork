/* Global settings, changed in the UI's Settings dialog: ~/.hooivork/settings.yml. Unlike config.yml (which you edit
   yourself and which is read once at startup), the backend writes this file and the settings apply right away.
   Every browser gets the new settings pushed (see push.ts). See doc/settings.md */

import { EventEmitter } from "node:events";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import * as path from "node:path";
import * as YAML from "yaml";
import { blockerMaxChecksRange, blockerMaxIntervalRange, blockerModels, defaultSettings, editorIdPattern, getAccountError, getListenerError, mcpToolNamePattern, getListenerHostHeader, isNewConversationModel, isNewConversationPermissionMode, normalizeListenerHost, sendKeys, type ClaudeAccount, type Listener, type Settings } from "../shared/settings.ts";
import { paths } from "./config.ts";
import { getMacroError, getMacrosError, type Macro } from "../shared/macros.ts";

export { defaultSettings, type Settings };

/** Emits "changed" (the new Settings) after the settings file was written */
export const settingsEvents = new EventEmitter;

/** The values `editor` had in settings.yml before plugins added the editors, and the editor they stand for now */
const legacyEditors: Readonly<Record<string, string>> = { vscode: "vscode:vscode", nova: "nova:nova" };

/** A whole number in the range, or undefined */
function inRange(value: unknown, [min, max]: readonly [number, number]): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/** Keep the known settings with a valid value, use the default for the others */
function validate(input: Partial<Record<keyof Settings, unknown>>): Settings {
  return {
    sendKey: sendKeys.includes(input.sendKey as Settings["sendKey"]) ? input.sendKey as Settings["sendKey"] : defaultSettings.sendKey,
    collapseToolCalls: typeof input.collapseToolCalls === "boolean" ? input.collapseToolCalls : defaultSettings.collapseToolCalls,
    showThinking: typeof input.showThinking === "boolean" ? input.showThinking : defaultSettings.showThinking,
    promptSuggestions: typeof input.promptSuggestions === "boolean" ? input.promptSuggestions : defaultSettings.promptSuggestions,
    claudeTasks: typeof input.claudeTasks === "boolean" ? input.claudeTasks : defaultSettings.claudeTasks,
    blockerMaxChecks: inRange(input.blockerMaxChecks, blockerMaxChecksRange) ?? defaultSettings.blockerMaxChecks,
    blockerMaxInterval: inRange(input.blockerMaxInterval, blockerMaxIntervalRange) ?? defaultSettings.blockerMaxInterval,
    blockerModel: blockerModels.some(([model]) => model === input.blockerModel) ? input.blockerModel as Settings["blockerModel"] : defaultSettings.blockerModel,
    blockerTools: validToolNames(input.blockerTools),
    editor: validEditor(input.editor) ?? defaultSettings.editor,
    newConversationPermissionMode: isNewConversationPermissionMode(input.newConversationPermissionMode) ? input.newConversationPermissionMode : defaultSettings.newConversationPermissionMode,
    newConversationModel: isNewConversationModel(input.newConversationModel) ? input.newConversationModel : defaultSettings.newConversationModel,
    listeners: validListeners(input.listeners),
    keepAwake: typeof input.keepAwake === "boolean" ? input.keepAwake : defaultSettings.keepAwake,
    macros: validMacros(input.macros),
    accounts: validAccounts(input.accounts)
  };
}

/** The valid listeners, each once, with their host normalized. Anything else is left out */
function validListeners(value: unknown): Listener[] {
  if (!Array.isArray(value))
    return [];
  const result: Listener[] = [];
  const seen = new Set<string>();
  for (const item of value as Array<Partial<Listener> | null>) {
    if (typeof item?.host !== "string")
      continue;
    const listener = { host: normalizeListenerHost(item.host), port: item.port as number };
    const key = getListenerHostHeader(listener);
    if (getListenerError(listener) || seen.has(key))
      continue;
    seen.add(key);
    result.push(listener);
  }
  return result;
}

/** The valid macros, each name once: an invalid one is left out (eg. one edited by hand) */
function validMacros(value: unknown): Macro[] {
  if (!Array.isArray(value))
    return [];
  const result: Macro[] = [];
  for (const item of value as Array<Partial<Macro> | null>) {
    const macro = { name: item?.name, workspaceId: item?.workspaceId, prompt: item?.prompt } as Macro;
    if (!getMacroError(macro, result))
      result.push(macro);
  }
  return result;
}

/** The valid accounts, each id and folder once. Anything else is left out */
function validAccounts(value: unknown): ClaudeAccount[] {
  if (!Array.isArray(value))
    return [];
  const result: ClaudeAccount[] = [];
  for (const item of value as Array<Partial<ClaudeAccount> | null>) {
    const account = { id: item?.id, title: item?.title, configDir: item?.configDir } as ClaudeAccount;
    if (getAccountError(account) || result.some(other => other.id === account.id || other.configDir === account.configDir))
      continue;
    result.push(account);
  }
  return result;
}

/** The valid MCP tool names, each once. Anything else is left out */
function validToolNames(value: unknown): string[] {
  if (!Array.isArray(value))
    return [];
  return [...new Set(value.filter((name): name is string => typeof name === "string" && mcpToolNamePattern.test(name)))];
}

/** An editor's id. Any plugin's: its plugin may be disabled now, the choice is kept for when it's enabled again */
function validEditor(value: unknown): string | undefined {
  if (typeof value !== "string")
    return undefined;
  return value === "" || editorIdPattern.test(value) ? value : undefined;
}

export async function readSettings(): Promise<Settings> {
  let text: string;
  try {
    text = await readFile(paths.settings, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      return { ...defaultSettings };
    throw e;
  }
  const stored = (YAML.parse(text) ?? {}) as Partial<Settings>;
  //Before plugins added the editors, the setting was "vscode" or "nova"
  if (typeof stored.editor === "string" && Object.hasOwn(legacyEditors, stored.editor))
    stored.editor = legacyEditors[stored.editor];
  return validate(stored);
}

let queue: Promise<unknown> = Promise.resolve();

/** Change some settings. Unknown settings are ignored, invalid values are refused */
export async function updateSettings(changes: Partial<Settings>): Promise<Settings> {
  for (const [key, value] of Object.entries(changes ?? {})) {
    if (!(key in defaultSettings))
      continue;
    //Say what is wrong with a macro, rather than only that the list is invalid
    const macrosError = key === "macros" ? getMacrosError(value as Macro[]) : "";
    if (macrosError)
      throw new Error(macrosError);
    //Compared as JSON: a list (listeners) is a new array after validating
    if (JSON.stringify(validate({ [key]: value })[key as keyof Settings]) !== JSON.stringify(value))
      throw new Error(`Invalid value for setting '${key}': ${JSON.stringify(value)}`);
  }
  const run = queue.then(async () => {
    const settings = validate({ ...await readSettings(), ...changes });
    await mkdir(path.dirname(paths.settings), { recursive: true });
    const tmp = paths.settings + ".tmp";
    await writeFile(tmp, YAML.stringify(settings));
    await rename(tmp, paths.settings); //atomic replace
    settingsEvents.emit("changed", settings);
    return settings;
  });
  queue = run.catch(() => { });
  return run;
}
