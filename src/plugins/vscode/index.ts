/* VS Code plugin: "Open in VS Code" in the context menu of a workspace. It writes a VS Code workspace file with the
   workspace's folders (in their order, the primary folder first) and opens it in VS Code.

   The file is ~/.hooivork/workspaces/<workspace id>/vscode/<slug of the title>.code-workspace. Enable the plugin in the
   Settings dialog (Plugins); its VS Code page sets the command that opens a file in VS Code.

   Before opening, it installs Hooivork's VS Code extension (vscode-extension/, packaged into
   dist/vscode/hooivork-vscode.vsix by npm run build) into VS Code if this version isn't there yet, unless that is
   turned off on its settings page. When the workspace's folders change, it updates the file if it exists, so VS Code
   windows that have it open follow. See doc/plugins.md and doc/vscode-extension.md */

import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Plugin, PluginSettingField } from "../../server/plugins.ts";
import { parseSettingsYaml } from "../../shared/settingsyaml.ts";

const execFileAsync = promisify(execFile);

const extension = ".code-workspace";

/** The name of the workspace file for a title: lowercase letters, digits and dashes */
export function slugify(title: string) {
  return title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "workspace";
}

/** Write the workspace file for `folders` in `dir`. Only `folders` is replaced: anything else VS Code (or you) put in
    the file stays. `settings` are merged into the file's "settings": each one replaces the same setting there, the
    others stay. A file for an older title is renamed, so VS Code's settings in it are kept. Returns its path */
export async function writeWorkspaceFile(dir: string, title: string, folders: string[], settings: Record<string, unknown> = {}) {
  const file = path.join(dir, slugify(title) + extension);
  const existing = await listWorkspaceFiles(dir);
  const previous = existing.includes(file) ? file : existing[0];

  let content = previous ? await readWorkspaceFile(previous) : {};
  content = { ...content, folders: toFolders(folders) };
  if (Object.keys(settings).length) {
    const current = content.settings && typeof content.settings === "object" && !Array.isArray(content.settings) ? content.settings as Record<string, unknown> : {};
    content.settings = { ...current, ...settings };
  }
  await saveWorkspaceFile(file, content);
  for (const other of existing)
    if (other !== file)
      await rm(other, { force: true });
  return file;
}

/** Update the folders in the workspace file in `dir`, if there is one, so VS Code windows that have it open follow.
    It keeps its name (a window that has it open would lose it), and isn't touched when its folders are the same, or
    when none of them can be resolved (that would empty the window). Returns its path if it was written */
export async function updateWorkspaceFile(dir: string, folders: string[]): Promise<string | null> {
  const [file] = await listWorkspaceFiles(dir);
  if (!file || !folders.length)
    return null;
  const content = await readWorkspaceFile(file);
  if (JSON.stringify(content.folders) === JSON.stringify(toFolders(folders)))
    return null;
  await saveWorkspaceFile(file, { ...content, folders: toFolders(folders) });
  return file;
}

/** The workspace files in `dir`: only ever one, unless someone put more there. None if `dir` doesn't exist */
async function listWorkspaceFiles(dir: string) {
  try {
    return (await readdir(dir)).filter(name => name.endsWith(extension)).sort().map(name => path.join(dir, name));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      return [];
    throw e;
  }
}

async function readWorkspaceFile(file: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`Cannot update ${file}, it isn't plain JSON (${(e as Error).message}). Fix or remove it`);
  }
}

async function saveWorkspaceFile(file: string, content: Record<string, unknown>) {
  const tmp = file + ".tmp";
  await writeFile(tmp, JSON.stringify(content, null, "\t") + "\n");
  await rename(tmp, file); //atomic, so VS Code never reads half a file
}

function toFolders(folders: string[]) {
  return folders.map(folder => ({ path: folder }));
}

const defaultCommand = process.platform === "darwin" ? ["open", "-a", "Visual Studio Code"] : ["code"];

/** VS Code's command line tool. On macOS `code` is often not on the PATH, but it is in the app */
const macCli = "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code";
const defaultCli = process.platform === "darwin" && existsSync(macCli) ? [macCli] : ["code"];

/** The extension's id in VS Code: <publisher>.<name> of vscode-extension/package.json */
export const extensionId = "webhare.hooivork-vscode";

/** The package's root: this file is src/plugins/vscode/index.ts in a checkout, dist/plugins/vscode/index.js in the
    npm package */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
/** The packaged extension, made by npm run build. Not there in a checkout that wasn't built */
export const vsixPath = path.join(packageRoot, "dist", "vscode", "hooivork-vscode.vsix");
/** The extension has Hooivork's version (npm version keeps them the same) */
const hooivorkVersion = String((JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8")) as { version: unknown }).version);

/** In a checkout (not the npm package) the extension's sources are there, and Reinstall builds the .vsix from them
    first: otherwise it would install whatever was built last, which is easily older than the sources */
const isCheckout = existsSync(path.join(packageRoot, "vscode-extension", "src"));
/** How Reinstall builds the .vsix in a checkout, run in the package's root. Tests replace it */
export const extensionBuild = { command: ["npm", "run", "build:vsix"] };

/** Build the .vsix from the checkout's sources */
async function buildExtension() {
  const [cmd, ...args] = extensionBuild.command;
  try {
    await execFileAsync(cmd, args, { cwd: packageRoot, timeout: 300_000, maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    const output = ((e as { stderr?: string }).stderr || (e as { stdout?: string }).stdout || (e as Error).message).trim();
    throw new Error(`Building the extension ('${extensionBuild.command.join(" ")}') failed: ${output.split("\n").slice(-15).join("\n")}`);
  }
}

/** The versions of the extension known to be installed, by the CLI that was asked, so it is only checked once */
const installed = new Map<string, string>();

/** Run VS Code's CLI. Returns its output */
async function runCli(cli: string[], args: string[], timeout: number) {
  try {
    return (await execFileAsync(cli[0], [...cli.slice(1), ...args], { timeout })).stdout;
  } catch (e) {
    throw new Error(`'${[...cli, ...args].join(" ")}' failed: ${(e as Error & { stderr?: string }).stderr?.trim() || (e as Error).message}`);
  }
}

/** Install the extension from `vsix` with VS Code's CLI, also when this version is installed already */
export async function installExtension(cli: string[], vsix: string, version: string) {
  await runCli(cli, ["--install-extension", vsix, "--force"], 120_000);
  installed.set(cli.join("\0"), version);
}

/** Install the extension from `vsix` with VS Code's CLI, unless `version` of it is installed already. Returns
    whether it installed it */
export async function ensureExtension(cli: string[], vsix: string, version: string): Promise<boolean> {
  if (installed.get(cli.join("\0")) === version)
    return false;
  const list = await runCli(cli, ["--list-extensions", "--show-versions"], 30_000);
  const current = list.split("\n").some(line => line.trim().toLowerCase() === `${extensionId}@${version}`);
  if (current)
    installed.set(cli.join("\0"), version);
  else
    await installExtension(cli, vsix, version);
  return !current;
}

export const title = "VS Code";
export const description = "Open in VS Code in the context menu of a workspace: opens its folders as a VS Code workspace. And VS Code as the editor for Open in editor in the chat";
export const settingFields: PluginSettingField[] = [
  {
    key: "workspaceSettings",
    title: "Settings for the workspace (YAML)",
    type: "yaml",
    placeholder: "editor.tabSize: 2\nfiles.autoSave: afterDelay",
    hint: "VS Code settings, one per line as name: value. Opening a workspace writes them into the \"settings\" of its workspace file: each replaces the same setting there, and the other settings stay. Only valid YAML is applied: otherwise Open in VS Code warns, and opens the workspace without them."
  },
  {
    key: "command",
    title: "Command to open a file in VS Code",
    type: "command",
    placeholder: defaultCommand.map(arg => arg.includes(" ") ? `"${arg}"` : arg).join(" "),
    hint: "The workspace file is added as its last argument. Eg. code, or open -a Cursor for an editor like VS Code. Empty: " +
      (process.platform === "darwin" ? "open -a \"Visual Studio Code\"" : "code")
  },
  {
    key: "installExtension",
    title: "Install the Hooivork extension in VS Code",
    type: "checkbox",
    default: true,
    hint: "Open in VS Code first installs Hooivork's extension into VS Code (once per Hooivork version). It shows the workspace's conversations, todo list and chat in a view of the window"
  },
  {
    key: "cli",
    title: "VS Code's command line tool",
    type: "command",
    placeholder: defaultCli.map(arg => arg.includes(" ") ? `"${arg}"` : arg).join(" "),
    hint: "Installs the extension. For another editor like VS Code, its own, eg. cursor. Empty: " + defaultCli.map(arg => arg.includes(" ") ? `"${arg}"` : arg).join(" ")
  }
];

export function createPlugin(settings: Record<string, unknown>): Plugin {
  const command = Array.isArray(settings.command) && settings.command.length ? settings.command.map(String) : defaultCommand;
  const cli = Array.isArray(settings.cli) && settings.cli.length ? settings.cli.map(String) : defaultCli;
  const autoInstall = settings.installExtension !== false;
  const workspaceSettings = typeof settings.workspaceSettings === "string" ? settings.workspaceSettings : "";

  return {
    name: "vscode",
    //Open in editor in the chat opens files in VS Code (the extension in VS Code opens them in its own window anyway)
    editors: [
      {
        id: "vscode",
        title: "VS Code",
        url: "vscode://file{path}",
        lineUrl: "vscode://file{path}:{line}"
      }
    ],
    settingsActions: [
      {
        id: "reinstall",
        title: "Reinstall the extension in VS Code",
        hint: isCheckout
          ? "Builds Hooivork's extension from this checkout (npm run build:vsix) and installs it again, also when VS Code has this version already, eg. after you changed the UI"
          : "Installs Hooivork's extension again, also when VS Code has this version already",
        run: async () => {
          if (isCheckout)
            await buildExtension();
          if (!existsSync(vsixPath))
            throw new Error(`There is no packaged extension at ${vsixPath}. Build it first with npm run build:vsix`);
          await installExtension(cli, vsixPath, hooivorkVersion);
          const built = statSync(vsixPath).mtime.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
          return `${isCheckout ? "Built and installed" : "Installed"} version ${hooivorkVersion} (built ${built}). Run Developer: Reload Window in the VS Code windows that show Hooivork to load it.`;
        }
      }
    ],
    //Keep the folders of a window that is open on the workspace up to date: VS Code follows changes to its file
    workspaceChanged: async ({ folders, dataDir }) => {
      await updateWorkspaceFile(dataDir, folders);
    },
    workspaceActions: [
      {
        id: "open",
        title: "Open in VS Code",
        toolbar: true,
        run: async ({ title, folders, dataDir }) => {
          if (!folders.length)
            throw new Error(`Workspace '${title}' has no folders that can be found`);
          //Invalid settings are not applied, but the workspace still opens: the warning says why
          const parsed = parseSettingsYaml(workspaceSettings);
          const file = await writeWorkspaceFile(dataDir, title, folders, parsed.settings ?? {});
          //A checkout that wasn't built has no extension to install: open it without
          let installError = "";
          if (autoInstall && existsSync(vsixPath))
            await ensureExtension(cli, vsixPath, hooivorkVersion).catch((e: Error) => installError = e.message);
          try {
            await execFileAsync(command[0], [...command.slice(1), file], { timeout: 15_000 });
          } catch (e) {
            throw new Error(`Cannot start VS Code ('${command.join(" ")}'): ${(e as Error & { stderr?: string }).stderr?.trim() || (e as Error).message}`);
          }
          if (parsed.error)
            throw new Error(`Opened in VS Code, but the settings weren't applied. ${parsed.error}`);
          if (installError)
            throw new Error(`Opened in VS Code, but couldn't install the Hooivork extension: ${installError}`);
        }
      }
    ]
  };
}
