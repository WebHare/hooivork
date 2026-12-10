/* WebHare plugin: lets a workspace work in the WebHare platform checkout or in a module, by name.

   It only talks to WebHare through its `wh` command, so Hooivork itself doesn't depend on WebHare. Enable it in the
   Settings dialog (Plugins); its WebHare page sets the command to run wh. */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import type { Plugin, PluginSettingField } from "../../server/plugins.ts";

const execFileAsync = promisify(execFile);

/** How long to trust what wh told us. Modules rarely move */
const cacheTime = 60_000;

/** Worktrees of the platform checkout are in .claude/worktrees, where Claude Code makes them too. Each one's branch is
    worktree-<name>, as Claude Code names it */
const worktreesFolder = path.join(".claude", "worktrees");

/** The choices for a platform folder in the workspace dialog: the main checkout, a worktree in .claude/worktrees, or a
    new one */
const platformGroup = { id: "webhare-platform", title: "WebHare platform" };

function stripSlash(folder: string) {
  return folder.length > 1 ? folder.replace(/\/+$/, "") : folder;
}

/** A worktree's name is its folder's name: letters, digits, dots, dashes and underscores, no ".." */
function isWorktreeName(name: string) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && !name.includes("..");
}

function checkWorktreeName(name: string) {
  if (!name)
    throw new Error("No worktree name given");
  if (!isWorktreeName(name))
    throw new Error(`Invalid worktree name '${name}': use letters, digits, dots, dashes and underscores`);
  return name;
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

  /** The folder of a worktree in the platform checkout (it may not exist yet) */
  async function worktreePath(name: string) {
    return path.join(await getPlatformFolder(), worktreesFolder, checkWorktreeName(name));
  }

  /** The names of the git checkouts in the platform checkout's .claude/worktrees */
  async function listWorktrees(): Promise<string[]> {
    const dir = path.join(await getPlatformFolder(), worktreesFolder);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT")
        return [];
      throw e;
    }
    return entries.filter(e => e.isDirectory() && isWorktreeName(e.name) && existsSync(path.join(dir, e.name, ".git")))
      .map(e => e.name).sort();
  }

  return {
    name: "webhare",
    workFolderTypes: [
      {
        type: "webhare:platform",
        title: "Main checkout",
        group: platformGroup,
        input: "none",
        resolve: getPlatformFolder,
        describe: () => "WebHare platform"
      }, {
        type: "webhare:worktree",
        title: "Existing worktree",
        group: platformGroup,
        input: "select",
        valueTitle: "Worktree",
        getOptions: async () => (await listWorktrees()).map(name => ({ value: name, title: name })),
        resolve: async name => {
          const dir = await worktreePath(name);
          if (!existsSync(dir))
            throw new Error(`Worktree '${name}' doesn't exist (anymore)`);
          return dir;
        },
        describe: name => `WebHare worktree ${name}`
      }, {
        type: "webhare:newworktree",
        title: "New worktree",
        group: platformGroup,
        input: "text",
        valueTitle: "Name",
        resolve: worktreePath,
        /** Creates the worktree when the workspace stores the folder, from the platform checkout's HEAD, on a new branch */
        prepare: async name => {
          const platform = await getPlatformFolder();
          const dir = path.join(platform, worktreesFolder, checkWorktreeName(name));
          if (existsSync(dir))
            throw new Error(`The worktree '${name}' already exists: choose it as an existing worktree instead`);
          await mkdir(path.dirname(dir), { recursive: true });
          try {
            await execFileAsync("git", ["-C", platform, "worktree", "add", "-b", `worktree-${name}`, dir], { timeout: 120_000 });
          } catch (e) {
            throw new Error(`Cannot create worktree '${name}': ${(e as Error & { stderr?: string }).stderr?.trim() || (e as Error).message}`);
          }
        },
        describe: name => `WebHare worktree ${name}`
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
