/* VS Code plugin: "Open in VS Code" in the context menu of a workspace. It writes a VS Code workspace file with the
   workspace's folders (in their order, the primary folder first) and opens it in VS Code.

   The file is ~/.hooivork/workspaces/<task id>/vscode/<slug of the title>.code-workspace. Enable the plugin in the
   Settings dialog (Plugins); its VS Code page sets the command that opens a file in VS Code. */

import { execFile } from "node:child_process";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import type { Plugin, PluginSettingField } from "../../server/plugins.ts";

const execFileAsync = promisify(execFile);

const extension = ".code-workspace";

/** The name of the workspace file for a title: lowercase letters, digits and dashes */
export function slugify(title: string) {
  return title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "workspace";
}

/** Write the workspace file for `folders` in `dir`. Only `folders` is replaced: anything else VS Code (or you) put in
    the file stays. A file for an older title is renamed, so VS Code's settings in it are kept. Returns its path */
export async function writeWorkspaceFile(dir: string, title: string, folders: string[]) {
  const file = path.join(dir, slugify(title) + extension);
  const existing = (await readdir(dir)).filter(name => name.endsWith(extension)).map(name => path.join(dir, name));
  const previous = existing.includes(file) ? file : existing[0];

  let content: Record<string, unknown> = {};
  if (previous) {
    try {
      content = JSON.parse(await readFile(previous, "utf8")) as Record<string, unknown>;
    } catch (e) {
      throw new Error(`Cannot update ${previous}, it isn't plain JSON (${(e as Error).message}). Fix or remove it`);
    }
  }
  content = { ...content, folders: folders.map(folder => ({ path: folder })) };

  const tmp = file + ".tmp";
  await writeFile(tmp, JSON.stringify(content, null, "\t") + "\n");
  await rename(tmp, file);
  for (const other of existing)
    if (other !== file)
      await rm(other, { force: true });
  return file;
}

const defaultCommand = process.platform === "darwin" ? ["open", "-a", "Visual Studio Code"] : ["code"];

export const title = "VS Code";
export const description = "Open in VS Code in the context menu of a workspace: opens its folders as a VS Code workspace";
export const settingFields: PluginSettingField[] = [
  {
    key: "command",
    title: "Command to open a file in VS Code",
    type: "command",
    placeholder: defaultCommand.map(arg => arg.includes(" ") ? `"${arg}"` : arg).join(" "),
    hint: "The workspace file is added as its last argument. Eg. code, or open -a Cursor for an editor like VS Code. Empty: " +
      (process.platform === "darwin" ? "open -a \"Visual Studio Code\"" : "code")
  }
];

export function createPlugin(settings: Record<string, unknown>): Plugin {
  const command = Array.isArray(settings.command) && settings.command.length ? settings.command.map(String) : defaultCommand;

  return {
    name: "vscode",
    workspaceActions: [
      {
        id: "open",
        title: "Open in VS Code",
        run: async ({ title, folders, dataDir }) => {
          if (!folders.length)
            throw new Error(`Workspace '${title}' has no folders that can be found`);
          const file = await writeWorkspaceFile(dataDir, title, folders);
          try {
            await execFileAsync(command[0], [...command.slice(1), file], { timeout: 15_000 });
          } catch (e) {
            throw new Error(`Cannot start VS Code ('${command.join(" ")}'): ${(e as Error & { stderr?: string }).stderr?.trim() || (e as Error).message}`);
          }
        }
      }
    ]
  };
}
