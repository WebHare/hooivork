/* Hooivork's VS Code extension (vscode-extension/) as the backend knows it: which build of it goes with this
   backend, and the packaged .vsix to install. The extension compares its own build with this (getExtensionInfo in
   api.ts) and updates itself from the .vsix (prepareExtension). Also used by the VS Code plugin, which installs the
   extension on Open in VS Code, and by scripts/stampvscode.ts, which stamps a build. See "Keeping it up to date" in
   doc/vscode-extension.md */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { webviewProtocol, type ExtensionBuild } from "../shared/webview.ts";

export type { ExtensionBuild };

const execFileAsync = promisify(execFile);

/** The package's root: this file is src/server/ in a checkout, dist/server/ in the npm package */
export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** The packaged extension, made by npm run build (build:vsix). Not there in a checkout that wasn't built */
export const vsixPath = path.join(packageRoot, "dist", "vscode", "hooivork-vscode.vsix");
/** The stamp of that .vsix (an ExtensionBuild), written next to it by build:vsix */
const vsixStampPath = path.join(packageRoot, "dist", "vscode", "build.json");
/** In a checkout (not the npm package) the extension's sources are there: its build is that of the sources, and a
    .vsix that is older than them is built again before it is installed */
export const isCheckout = existsSync(path.join(packageRoot, "vscode-extension", "src"));
/** How the .vsix is built in a checkout, run in the package's root. Tests replace it */
export const extensionBuild = { command: ["npm", "run", "build:vsix"] };

/** What goes into the extension (the webview's UI and the extension itself), relative to the package's root. The
    backend's sources (src/server) don't: the UI only imports types from there */
const buildSources = ["src/client", "src/shared", "vscode-extension/src", "vscode-extension/package.json", "vite.vscode.config.ts"];

function listFiles(root: string, rel: string): string[] {
  const full = path.join(root, rel);
  if (!existsSync(full))
    return [];
  if (!statSync(full).isDirectory())
    return [rel];
  return readdirSync(full, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith("."))
    .flatMap(entry => entry.isDirectory() ? listFiles(root, path.posix.join(rel, entry.name)) : entry.isFile() ? [path.posix.join(rel, entry.name)] : []);
}

/** The build id of the extension's sources in `root` (a checkout): a hash of their names and contents. Any change
    to them gives another id, also one that doesn't change the version */
export function extensionBuildId(root = packageRoot): string {
  const hash = createHash("sha256");
  for (const file of buildSources.flatMap(source => listFiles(root, source)).sort()) {
    hash.update(`${file}\0`);
    hash.update(readFileSync(path.join(root, file)));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/** Hooivork's version, from its package.json */
export function hooivorkVersion(): string {
  return String((JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8")) as { version: unknown }).version);
}

/** The stamp of the packaged .vsix, null if there is none (or it can't be read) */
export function readVsixStamp(): ExtensionBuild | null {
  try {
    const stamp = JSON.parse(readFileSync(vsixStampPath, "utf8")) as Partial<ExtensionBuild>;
    return { version: String(stamp.version ?? ""), buildId: String(stamp.buildId ?? ""), protocol: Number(stamp.protocol) || 0 };
  } catch {
    return null;
  }
}

/** The build of the extension that goes with this backend: in a checkout that of its sources, in the npm package
    that of its .vsix. buildId "" if that is unknown (a package without a stamp): then only the version and the
    protocol can be compared */
export function expectedExtension(): ExtensionBuild {
  return {
    version: hooivorkVersion(),
    buildId: isCheckout ? extensionBuildId() : readVsixStamp()?.buildId ?? "",
    protocol: webviewProtocol
  };
}

/** Build the .vsix from the checkout's sources */
export async function buildExtension() {
  const [cmd, ...args] = extensionBuild.command;
  try {
    await execFileAsync(cmd, args, { cwd: packageRoot, timeout: 300_000, maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    const output = ((e as { stderr?: string }).stderr || (e as { stdout?: string }).stdout || (e as Error).message).trim();
    throw new Error(`Building the extension ('${extensionBuild.command.join(" ")}') failed: ${output.split("\n").slice(-15).join("\n")}`);
  }
}

/** A building .vsix, so that views asking at the same time don't build it twice */
let building: Promise<void> | null = null;

/** The .vsix with the expected build, to install. In a checkout it is built first when it is missing or older than
    the sources. Throws when there is none */
export async function prepareExtension(): Promise<ExtensionBuild & { vsixPath: string }> {
  if (isCheckout && (!existsSync(vsixPath) || readVsixStamp()?.buildId !== extensionBuildId())) {
    building ??= buildExtension().finally(() => building = null);
    await building;
  }
  const stamp = readVsixStamp();
  if (!existsSync(vsixPath) || !stamp)
    throw new Error(`There is no packaged extension at ${vsixPath}. Build it first with npm run build:vsix`);
  return { ...stamp, vsixPath };
}
