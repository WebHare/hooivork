/* Global settings, changed in the UI's Settings dialog: ~/.hooivork/settings.yml. Unlike config.yml (which you edit
   yourself and which is read once at startup), the backend writes this file and the settings apply right away.
   Every browser gets the new settings pushed (see push.ts). See doc/settings.md */

import { EventEmitter } from "node:events";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import * as path from "node:path";
import * as YAML from "yaml";
import { blockerMaxChecksRange, blockerMaxIntervalRange, blockerModels, defaultSettings, editors, sendKeys, type Settings } from "../shared/settings.ts";
import { paths } from "./config.ts";

export { defaultSettings, type Settings };

/** Emits "changed" (the new Settings) after the settings file was written */
export const settingsEvents = new EventEmitter;

/** A whole number in the range, or undefined */
function inRange(value: unknown, [min, max]: readonly [number, number]): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/** Keep the known settings with a valid value, use the default for the others */
function validate(input: Partial<Record<keyof Settings, unknown>>): Settings {
  return {
    sendKey: sendKeys.includes(input.sendKey as Settings["sendKey"]) ? input.sendKey as Settings["sendKey"] : defaultSettings.sendKey,
    collapseToolCalls: typeof input.collapseToolCalls === "boolean" ? input.collapseToolCalls : defaultSettings.collapseToolCalls,
    blockerMaxChecks: inRange(input.blockerMaxChecks, blockerMaxChecksRange) ?? defaultSettings.blockerMaxChecks,
    blockerMaxInterval: inRange(input.blockerMaxInterval, blockerMaxIntervalRange) ?? defaultSettings.blockerMaxInterval,
    blockerModel: blockerModels.some(([model]) => model === input.blockerModel) ? input.blockerModel as Settings["blockerModel"] : defaultSettings.blockerModel,
    editor: editors.some(([editor]) => editor === input.editor) ? input.editor as Settings["editor"] : defaultSettings.editor
  };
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
  return validate((YAML.parse(text) ?? {}) as Partial<Settings>);
}

let queue: Promise<unknown> = Promise.resolve();

/** Change some settings. Unknown settings are ignored, invalid values are refused */
export async function updateSettings(changes: Partial<Settings>): Promise<Settings> {
  for (const [key, value] of Object.entries(changes ?? {})) {
    if (!(key in defaultSettings))
      continue;
    if (validate({ [key]: value })[key as keyof Settings] !== value)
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
