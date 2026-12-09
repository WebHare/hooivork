/* WebHare plugin: lets a workspace work in the WebHare platform checkout or in a module, by name.

   It only talks to WebHare through its `wh` command, so Hooivork itself doesn't depend on WebHare. Enable it in the
   Settings dialog (Plugins); its WebHare page sets the command to run wh. */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import type { Plugin, PluginSettingField } from "../../server/plugins.ts";

const execFileAsync = promisify(execFile);

/** How long to trust what wh told us. Modules rarely move */
const cacheTime = 60_000;

function stripSlash(folder: string) {
  return folder.length > 1 ? folder.replace(/\/+$/, "") : folder;
}

export const title = "WebHare";
export const description = "Workspace folders that point at the WebHare platform checkout or a WebHare module by name";
export const settingFields: PluginSettingField[] = [
  {
    key: "command",
    title: "Command to run wh",
    type: "command",
    placeholder: "wh",
    hint: "Eg. /path/to/runkit @myserver wh to use a WebHare installation through runkit. Empty: wh"
  }
];

export function createPlugin(settings: Record<string, unknown>): Plugin {
  const command = Array.isArray(settings.command) && settings.command.length ? settings.command.map(String) : ["wh"];
  const cache = new Map<string, { expires: number; result: Promise<string> }>();

  /** Run a wh subcommand and return its output. Results are cached, failures aren't */
  function wh(...args: string[]): Promise<string> {
    const key = args.join(" ");
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now())
      return cached.result;

    const result = execFileAsync(command[0], [...command.slice(1), ...args], { timeout: 15_000 }).then(
      ({ stdout }) => stdout.trim(),
      (e: Error & { stderr?: string }) => {
        cache.delete(key);
        throw new Error(`'wh ${key}' failed: ${e.stderr?.trim() || e.message}`);
      });
    cache.set(key, { expires: Date.now() + cacheTime, result });
    return result;
  }

  /** The platform checkout. `wh getrootdir` gives the checkout for a source install, otherwise the whtree */
  async function getPlatformFolder() {
    const root = stripSlash(await wh("getrootdir"));
    return path.basename(root) === "whtree" && !existsSync(path.join(root, "whtree")) ? path.dirname(root) : root;
  }

  return {
    name: "webhare",
    workFolderTypes: [
      {
        type: "webhare:platform",
        title: "WebHare platform",
        input: "none",
        resolve: getPlatformFolder,
        describe: () => "WebHare platform"
      }, {
        type: "webhare:module",
        title: "WebHare module",
        input: "select",
        valueTitle: "Module",
        getOptions: async () => (await wh("getmodulelist")).split(/\s+/).filter(Boolean).sort().map(name => ({ value: name, title: name })),
        resolve: async module => {
          if (!/^[a-z0-9_]+$/.test(module))
            throw new Error(module ? `Invalid module name '${module}'` : "No module selected");
          return stripSlash(await wh("getmoduledir", module));
        },
        describe: module => `Module ${module}`
      }
    ]
  };
}
