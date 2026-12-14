/* File references in the chat: links Claude writes to files of the workspace, eg.
   [siterequest.ts:269](whtree/jssdk/router/src/siterequest.ts#L269).

   - The markdown-it rules (addFileLinkRules) resolve such a link against the conversation's work folders and mark it
     with the absolute path and line, so the UI can show the file inline or open it in an editor. A link to a path
     that isn't in the work folders loses its href, so it can't navigate the page (or the VS Code webview).
   - readFileView and getFileDiff are what the UI's viewer shows. They only read inside the work folders: the API is
     reachable with the access token, which must not give access to every file on the machine.

   See "File references" in doc/ui.md */

import { execFile } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import * as os from "node:os";
import path from "node:path";
import type MarkdownIt from "markdown-it";
type Markdown = InstanceType<typeof MarkdownIt>;
import type { Conversation, Workspace } from "./state.ts";
import { resolveWorkFolder } from "./state.ts";

/** What the link rules need to resolve links: the conversation's work folders as absolute paths, the folder it
    runs in first. Passed to markdown-it as its `env` */
export interface FileLinkEnv {
  folders: readonly string[];
  /** Folders' real paths, filled in by the rules */
  realFolders?: string[];
  /** Inside a link (so inline code in it isn't linked again) */
  inLink?: number;
}

export interface FileRef {
  /** As written: relative to a work folder, or absolute */
  path: string;
  line?: number;
  endLine?: number;
}

/** A reference in an href: a path without a scheme, with an optional #L12 or #L12-L20 (GitHub's style) or :12 */
export function parseFileHref(href: string): FileRef | null {
  if (!href || href.startsWith("#") || href.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(href))
    return null;
  let decoded = href;
  try {
    decoded = decodeURI(href);
  } catch {
    //keep it as written
  }
  const hash = decoded.indexOf("#");
  const fragment = hash >= 0 ? decoded.slice(hash + 1) : "";
  const ref = parseLineSuffix(hash >= 0 ? decoded.slice(0, hash) : decoded);
  const lines = /^L(\d+)(?:-L?(\d+))?$/.exec(fragment);
  if (lines) {
    ref.line = Number(lines[1]);
    if (lines[2])
      ref.endLine = Number(lines[2]);
  }
  return ref.path ? ref : null;
}

/** A path with an optional :line, :line:column or :line-endline after it (eg. inline code "src/main.ts:12") */
function parseLineSuffix(text: string): FileRef {
  const match = /^(.*?):(\d+)(?:[-:](\d+))?$/.exec(text);
  if (!match)
    return { path: text };
  //"file.ts:12-20" is a range, "file.ts:12:5" a column (ignored)
  const isRange = match[3] && text.includes("-", match[1].length);
  return { path: match[1], line: Number(match[2]), ...isRange ? { endLine: Number(match[3]) } : {} };
}

function expandHome(file: string) {
  return file.replace(/^~(?=\/|$)/, os.homedir());
}

/** Whether `file` (a real path) is `folder` (a real path) or inside it */
export function isInside(file: string, folder: string) {
  const rel = path.relative(folder, file);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function realFoldersOf(env: FileLinkEnv) {
  env.realFolders ??= env.folders.flatMap(folder => {
    try {
      return [realpathSync(folder)];
    } catch {
      return [];
    }
  });
  return env.realFolders;
}

/** The absolute path of a file the reference points to, if it is a file in one of the work folders. Relative paths
    are tried against each folder in turn. Symlinks are followed: the file they lead to must be inside a folder too */
export function resolveFileRef(env: FileLinkEnv, file: string): string | null {
  file = expandHome(file);
  const candidates = path.isAbsolute(file) ? [path.normalize(file)] : env.folders.map(folder => path.resolve(folder, file));
  const realFolders = realFoldersOf(env);
  for (const candidate of candidates) {
    try {
      const real = realpathSync(candidate);
      if (realFolders.some(folder => isInside(real, folder)) && statSync(real).isFile())
        return candidate;
    } catch {
      //doesn't exist
    }
  }
  return null;
}

/** The link for the editor, used when the UI doesn't handle the click itself (eg. in the chat log). Always VS Code's:
    the rendered HTML is kept, so it can't follow the editor setting or the enabled plugins. The UI opens the editor
    of the setting */
function fallbackEditorUrl(file: string, line?: number) {
  return `vscode://file${encodeURI(file)}${line ? `:${line}` : ""}`;
}

function markFileLink(attrs: Array<[string, string]>, file: string, ref: FileRef) {
  attrs.push(["class", "file-link"], ["data-file", file], ["title", file + (ref.line ? `:${ref.line}` : "")]);
  if (ref.line)
    attrs.push(["data-line", String(ref.line)]);
  if (ref.endLine)
    attrs.push(["data-end-line", String(ref.endLine)]);
  attrs.push(["href", fallbackEditorUrl(file, ref.line)]);
}

/** A link that opens a file at a line in the editor, eg. the line numbers of the diff of an edit (tooldiff.ts). `file`
    must already be resolved (resolveFileRef). Its class `file-link--editor` tells the chat to open it in the editor
    rather than in the viewer in the chat */
export function renderFileLineLink(file: string, line: number, text: string) {
  const attrs: Array<[string, string]> = [];
  markFileLink(attrs, file, { path: file, line });
  const escape = (value: string) => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  return `<a ${attrs.map(([name, value]) => `${name}="${escape(name === "class" ? value + " file-link--editor" : value)}"`).join(" ")}>${escape(text)}</a>`;
}

/** Inline code that may be a file name, eg. "src/main.ts" or "main.ts:12": a name with an extension, no spaces */
const fileLikeCode = /^(?:~?[\w@.+-]*\/)*[\w@+-][\w@.+-]*\.[A-Za-z0-9]+(?::\d+(?:[-:]\d+)?)?$/;

/** Mark links to files in the work folders (see the top of this file), and link inline code that is the path of
    such a file. `env` (a FileLinkEnv) is the env of the render call; without folders no link is resolved */
export function addFileLinkRules(md: Markdown) {
  const renderLinkOpen = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  const renderLinkClose = md.renderer.rules.link_close ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  const renderCode = md.renderer.rules.code_inline!;

  md.renderer.rules.link_open = (tokens, idx, options, rawEnv, self) => {
    const env = (rawEnv ?? {}) as Partial<FileLinkEnv>;
    env.inLink = (env.inLink ?? 0) + 1;
    const token = tokens[idx];
    const ref = parseFileHref(String(token.attrGet("href") ?? ""));
    if (ref) {
      const file = env.folders ? resolveFileRef(env as FileLinkEnv, ref.path) : null;
      const attrs = (token.attrs ?? []).filter(([name]) => name !== "href").map(([name, value]): [string, string] => [name, String(value)]);
      if (file)
        markFileLink(attrs, file, ref);
      else //a relative link would navigate the page itself
        attrs.push(["class", "file-link file-link--missing"], ["title", `Not found in the workspace's folders: ${ref.path}`]);
      token.attrs = attrs;
    }
    return renderLinkOpen(tokens, idx, options, env, self);
  };
  md.renderer.rules.link_close = (tokens, idx, options, rawEnv, self) => {
    const env = (rawEnv ?? {}) as Partial<FileLinkEnv>;
    env.inLink = Math.max(0, (env.inLink ?? 0) - 1);
    return renderLinkClose(tokens, idx, options, env, self);
  };
  md.renderer.rules.code_inline = (tokens, idx, options, rawEnv, self) => {
    const env = (rawEnv ?? {}) as Partial<FileLinkEnv>;
    const html = renderCode(tokens, idx, options, env, self);
    const content = tokens[idx].content.trim();
    if (env.inLink || !env.folders || !fileLikeCode.test(content))
      return html;
    const ref = parseLineSuffix(content);
    const file = resolveFileRef(env as FileLinkEnv, ref.path);
    if (!file)
      return html;
    const attrs: Array<[string, string]> = [];
    markFileLink(attrs, file, ref);
    return `<a${attrs.map(([name, value]) => ` ${name}="${md.utils.escapeHtml(value)}"`).join("")}>${html}</a>`;
  };
}

const folderCache = new Map<string, { at: number; folders: Promise<string[]> }>();
const folderCacheTime = 60_000;

/** The work folders of a conversation as absolute paths: the folder it runs in, then the workspace's folders. Resolving a
    folder may be slow (a plugin may run a command), so they're kept for a minute */
export function getConversationFolders(workspace: Workspace, conv: Conversation): Promise<string[]> {
  const key = JSON.stringify([conv.cwd, workspace.folders]);
  const cached = folderCache.get(key);
  if (cached && Date.now() - cached.at < folderCacheTime)
    return cached.folders;
  const folders = (async () => {
    const result = conv.cwd ? [conv.cwd] : [];
    for (const folder of workspace.folders) {
      try {
        const resolved = await resolveWorkFolder(folder);
        if (!result.includes(resolved))
          result.push(resolved);
      } catch {
        //left out: the workspace's dialog shows the error
      }
    }
    return result;
  })();
  for (const [oldKey, entry] of folderCache)
    if (Date.now() - entry.at >= folderCacheTime)
      folderCache.delete(oldKey);
  folderCache.set(key, { at: Date.now(), folders });
  return folders;
}

/** A file in the work folders, checked: its real path, and the folder it's in */
export async function checkFileInFolders(folders: readonly string[], file: string): Promise<{ real: string; folder: string; relPath: string }> {
  if (typeof file !== "string" || !path.isAbsolute(file))
    throw new Error("Invalid file path");
  let real: string;
  try {
    real = await realpath(file);
  } catch {
    throw new Error(`File not found: ${file}`);
  }
  for (const folder of folders) {
    let realFolder: string;
    try {
      realFolder = await realpath(folder);
    } catch {
      continue;
    }
    //The path as given must be in the folder too, so the path shown is the one Claude wrote
    if (isInside(real, realFolder)) {
      const relPath = isInside(path.normalize(file), folder) ? path.relative(folder, file) : path.relative(realFolder, real);
      if (!(await stat(real)).isFile())
        throw new Error(`Not a file: ${file}`);
      return { real, folder, relPath };
    }
  }
  throw new Error(`Not in the workspace's folders: ${file}`);
}

/** The most of a file that is read */
export const maxFileSize = 2 * 1024 * 1024;
/** The most lines sent at once. Of a longer file, the lines around the referenced line are sent */
export const maxViewLines = 5000;

export interface FileView {
  /** The absolute path asked for */
  path: string;
  /** Relative to the work folder it's in */
  relPath: string;
  folder: string;
  /** The lines from line number `firstLine` */
  lines: string[];
  firstLine: number;
  totalLines: number;
}

/** Whether data looks binary: it has a NUL byte (as git decides) */
function isBinary(data: Buffer) {
  return data.subarray(0, 8000).includes(0);
}

/** The lines of a file in the work folders, around `line` if it has too many */
export async function readFileView(folders: readonly string[], file: string, line?: number): Promise<FileView> {
  const { real, folder, relPath } = await checkFileInFolders(folders, file);
  const handle = await open(real, "r");
  let data: Buffer;
  try {
    const { size } = await handle.stat();
    if (size > maxFileSize)
      throw new Error(`The file is too large to show (${Math.round(size / 1024)} KB)`);
    data = Buffer.alloc(size);
    const { bytesRead } = await handle.read(data, 0, size, 0);
    data = data.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
  if (isBinary(data))
    throw new Error("This is a binary file");
  const all = data.toString("utf8").replace(/\r?\n$/, "").split(/\r?\n/);
  let start = 0;
  if (all.length > maxViewLines)
    start = Math.max(0, Math.min(all.length - maxViewLines, (line ?? 1) - 1 - maxViewLines / 2));
  return { path: file, relPath, folder, lines: all.slice(start, start + maxViewLines), firstLine: start + 1, totalLines: all.length };
}

/** A line of a diff. `oldLine`/`newLine`: its numbers in the old and new file, if it's in them */
export interface DiffLine {
  kind: "add" | "del" | "context" | "hunk";
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface FileDiff {
  path: string;
  relPath: string;
  folder: string;
  /** What the diff is, eg. "Uncommitted changes" or "Last changed in 48e23fe: Fix the language" */
  description: string;
  lines: DiffLine[];
  /** Lines were left out at the end, the diff being too long */
  truncated: boolean;
}

/** Most lines of a diff sent */
export const maxDiffLines = 5000;

function runGit(cwd: string, args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, timeout: 10_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }, (error, stdout) => {
      const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
      if (error && code === -1)
        reject(error);
      else
        resolve({ code, stdout });
    });
  });
}

/** The lines of a unified diff, from its first hunk on */
export function parseDiff(text: string): { lines: DiffLine[]; truncated: boolean } {
  const lines: DiffLine[] = [];
  let oldLine = 0, newLine = 0, inHunk = false;
  for (const raw of text.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      lines.push({ kind: "hunk", text: raw });
    } else if (raw.startsWith("diff --git")) {
      inHunk = false; //the next file's headers
    } else if (!inHunk) {
      continue;
    } else if (raw.startsWith("+")) {
      lines.push({ kind: "add", text: raw.slice(1), newLine: newLine++ });
    } else if (raw.startsWith("-")) {
      lines.push({ kind: "del", text: raw.slice(1), oldLine: oldLine++ });
    } else if (raw.startsWith(" ")) {
      lines.push({ kind: "context", text: raw.slice(1), oldLine: oldLine++, newLine: newLine++ });
    } //else "\ No newline at end of file", or the end
    if (lines.length >= maxDiffLines)
      return { lines, truncated: true };
  }
  return { lines, truncated: false };
}

const diffOptions = ["--no-color", "--no-ext-diff", "--no-textconv", "-U5"];

/** The changes to a file in the work folders: its uncommitted changes, or if it has none the commit that changed it
    last. A file git doesn't track is shown as all new */
export async function getFileDiff(folders: readonly string[], file: string): Promise<FileDiff> {
  const { real, folder, relPath } = await checkFileInFolders(folders, file);
  const cwd = path.dirname(real);
  const name = path.basename(real);
  const result = (description: string, text: string) => ({ path: file, relPath, folder, description, ...parseDiff(text) });

  const repo = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (repo.code !== 0)
    throw new Error("This file isn't in a git repository");

  const tracked = await runGit(cwd, ["ls-files", "--error-unmatch", "--", name]);
  if (tracked.code !== 0) {
    const untracked = await runGit(cwd, ["diff", "--no-index", ...diffOptions, "--", "/dev/null", name]);
    return result("Not in git yet: the whole file is new", untracked.stdout);
  }

  let uncommitted = await runGit(cwd, ["diff", "HEAD", ...diffOptions, "--", name]);
  if (uncommitted.code !== 0) //no commits yet
    uncommitted = await runGit(cwd, ["diff", "--cached", ...diffOptions, "--", name]);
  if (uncommitted.code === 0 && uncommitted.stdout.trim())
    return result("Uncommitted changes", uncommitted.stdout);

  const log = await runGit(cwd, ["log", "-1", "--format=%H%x00%h%x00%s%x00%ar", "--", name]);
  const [hash, short, subject, when] = log.stdout.trim().split("\0");
  if (log.code !== 0 || !hash)
    return { path: file, relPath, folder, description: "No changes", lines: [], truncated: false };
  const show = await runGit(cwd, ["show", ...diffOptions, "--format=", hash, "--", name]);
  return result(`Last changed in ${short} (${when}): ${subject}`, show.stdout);
}

/** The web page of a git remote, eg. git@github.com:org/repo.git → https://github.com/org/repo */
export function remoteWebUrl(remote: string): string | null {
  remote = remote.trim();
  let host: string, repoPath: string;
  const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(remote);
  if (scp && !/^[a-z]+:\/\//i.test(remote)) {
    [, host, repoPath] = scp;
  } else {
    let url: URL;
    try {
      url = new URL(remote);
    } catch {
      return null;
    }
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol))
      return null;
    host = url.hostname;
    repoPath = url.pathname;
  }
  repoPath = repoPath.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/, "");
  return repoPath ? `https://${host}/${repoPath}` : null;
}

/** A permalink to a file at a commit, for GitHub or GitLab (assumed for other hosts). `kind` names the host */
export function filePermalink(webUrl: string, commit: string, relPath: string, line?: number, endLine?: number): { url: string; kind: "GitHub" | "GitLab" } {
  const isGitHub = new URL(webUrl).hostname === "github.com";
  const file = relPath.split(path.sep).map(encodeURIComponent).join("/");
  const lines = line ? `#L${line}${endLine && endLine > line ? (isGitHub ? `-L${endLine}` : `-${endLine}`) : ""}` : "";
  return { url: `${webUrl}${isGitHub ? "" : "/-"}/blob/${commit}/${file}${lines}`, kind: isGitHub ? "GitHub" : "GitLab" };
}

/** A web link to a file in the work folders at the current commit, if its repository has a remote (origin, else the
    first one). null if there is none */
export async function getFileWebLink(folders: readonly string[], file: string, line?: number, endLine?: number): Promise<{ url: string; kind: "GitHub" | "GitLab" } | null> {
  const { real } = await checkFileInFolders(folders, file);
  const cwd = path.dirname(real);
  const top = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  const head = await runGit(cwd, ["rev-parse", "HEAD"]);
  if (top.code !== 0 || head.code !== 0)
    return null;
  const remotes = (await runGit(cwd, ["remote"])).stdout.split("\n").filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote)
    return null;
  const webUrl = remoteWebUrl((await runGit(cwd, ["remote", "get-url", remote])).stdout);
  if (!webUrl)
    return null;
  return filePermalink(webUrl, head.stdout.trim(), path.relative(await realpath(top.stdout.trim()), real), line, endLine);
}

/** Show a file in the work folders in the file manager of the machine the backend runs on: selected in the Finder on
    macOS and in Explorer on Windows; elsewhere its folder is opened */
export async function revealFile(folders: readonly string[], file: string): Promise<void> {
  await checkFileInFolders(folders, file);
  const [command, args] = process.platform === "darwin" ? ["open", ["-R", file]]
    : process.platform === "win32" ? ["explorer", [`/select,${file}`]]
      : ["xdg-open", [path.dirname(file)]];
  await new Promise<void>((resolve, reject) => {
    execFile(command, args, { timeout: 10_000 }, error => {
      //explorer exits with 1 even when it worked
      if (error && !(process.platform === "win32" && error.code === 1))
        reject(new Error(`Could not show the file: ${error.message}`));
      else
        resolve();
    });
  });
}
