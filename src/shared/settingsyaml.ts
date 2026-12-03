/* Settings written as YAML, eg. the settings of a plugin that are edited in a text box: a mapping of setting names to
   values, like the "settings" of a VS Code workspace file. Shared by the Settings dialog (which refuses to save invalid
   YAML) and the backend (which only applies what is valid). */

import * as YAML from "yaml";

export type ParsedSettings = { settings: Record<string, unknown>; error?: undefined } | { settings?: undefined; error: string };

/** Parse the text. Empty text (or only comments) is no settings. Anything but a mapping is an error, and so is YAML that
    doesn't parse; the error is the first line of the parser's message, with its line and column */
export function parseSettingsYaml(text: string): ParsedSettings {
  if (!text.trim())
    return { settings: {} };
  let value: unknown;
  try {
    value = YAML.parse(text);
  } catch (e) {
    return { error: `Not valid YAML: ${(e as Error).message.split("\n")[0]}` };
  }
  if (value === null || value === undefined)
    return { settings: {} };
  if (typeof value !== "object" || Array.isArray(value))
    return { error: "Not valid settings: write one setting per line, as name: value, eg. editor.tabSize: 2" };
  return { settings: value as Record<string, unknown> };
}
