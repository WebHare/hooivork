/* What changed in the git checkouts of a workspace's folders, for the UI: the commits of a folder since it left the main
   branch, the changed files of one of its changes (the unstaged ones, the staged ones or a commit) and the diff of one
   of those files (see "Folders and changes" in doc/ui.md). It only looks into the folders the workspace lists
   (folders.ts), and only at files that git reports, so the browser can't make it read anything else. */

import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import { listFolders } from "./folders.ts";

const execFileAsync = promisify(execFile);

/** Longer diffs are cut, so a huge change doesn't fill the browser */
const maxDiffLength = 1_000_000;
/** The branches the commits are listed back to: the first one that exists */
const mainBranches = ["origin/main", "origin/master"];

export interface ChangedFile {
  /** Relative to the checkout's folder */
  path: string;
  /** The two status letters of `git status --short`, eg. " M" (changed in the working tree), "??" (new file). For a
      commit, the letter of its change followed by a space, eg. "M " */
  status: string;
  /** For a renamed file: the path it had before */
  from?: string;
}

/** A commit of the list (see getCommitList) */
export interface CommitInfo {
  /** The full id */
  id: string;
  subject: string;
  /** When it was committed (ISO date) */
  date: string;
}

export interface CommitList {
  /** The folder has unstaged changes (in the working tree, or new files) */
  unstaged: boolean;
  /** The folder has staged changes */
  staged: boolean;
  /** The commits from HEAD back to where its branch left origin/main (or origin/master), newest first */
  commits: CommitInfo[];
}

/** Which changes are meant: "unstaged", "staged", or the full id of a commit */
export type ChangeSource = string;

async function git(dir: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", dir, ...args], { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** The folder of the workspace with this id, which must be a git checkout. Throws otherwise */
async function checkoutFolder(workspaceId: string, folder: string): Promise<string> {
  const found = (await listFolders(workspaceId)).find(row => row.id === folder);
  if (!found)
    throw new Error("That folder isn't one of the workspace's folders");
  if (!found.checkout)
    throw new Error(found.error || `${folder} is not a git checkout`);
  return folder;
}

function checkSource(source: ChangeSource) {
  if (source !== "unstaged" && source !== "staged" && !/^[0-9a-f]{40}$/.test(source))
    throw new Error(`'${source}' is not unstaged, staged or a commit`);
}

/** The commits and what is changed in a folder, which must be a checkout of the workspace */
export async function getCommitList(workspaceId: string, folder: string): Promise<CommitList> {
  const dir = await checkoutFolder(workspaceId, folder);
  const changed = await changedFilesIn(dir);
  return {
    unstaged: changed.some(f => f.status[1] !== " "),
    staged: changed.some(f => f.status[0] !== " " && f.status[0] !== "?"),
    commits: await commitsOf(dir)
  };
}

/** The commits from HEAD back to the commit where its branch left origin/main (or origin/master), newest first. None
    when there is no such branch (eg. no remote) or the checkout has no commit */
async function commitsOf(dir: string): Promise<CommitInfo[]> {
  for (const upstream of mainBranches) {
    const base = await git(dir, "merge-base", "HEAD", upstream).then(out => out.trim(), () => "");
    if (!base)
      continue;
    const output = await git(dir, "log", "--format=%H%x1f%s%x1f%aI%x1e", "HEAD", "--not", base);
    return output.split("\x1e").map(record => record.trim()).filter(Boolean).map(record => {
      const [id, subject, date] = record.split("\x1f");
      return { id, subject, date };
    });
  }
  return [];
}

/** The changed files of one source of a folder, which must be a checkout of the workspace */
export async function getChangedFiles(workspaceId: string, folder: string, source: ChangeSource): Promise<ChangedFile[]> {
  checkSource(source);
  return await filesOf(await checkoutFolder(workspaceId, folder), source);
}

/** Every change of the working tree and the index, as git status reports it */
async function changedFilesIn(dir: string): Promise<ChangedFile[]> {
  const output = await git(dir, "status", "--porcelain=v1", "-z", "--untracked-files=all");
  const entries = output.split("\0");
  const files: ChangedFile[] = [];
  for (let i = 0; i < entries.length; ++i) {
    const entry = entries[i];
    if (entry.length < 4)
      continue;
    const status = entry.slice(0, 2);
    const file: ChangedFile = { path: entry.slice(3), status };
    if (status[0] === "R" || status[0] === "C")
      file.from = entries[++i]; //a rename or copy is followed by the path it came from
    files.push(file);
  }
  return files;
}

/** The changed files of a source: the unstaged ones (the working tree against the index), the staged ones (the index
    against the last commit), or the files of a commit */
async function filesOf(dir: string, source: ChangeSource): Promise<ChangedFile[]> {
  if (source === "unstaged")
    return (await changedFilesIn(dir)).filter(f => f.status[1] !== " ").map(f => ({ path: f.path, status: f.status === "??" ? "??" : ` ${f.status[1]}` }));
  if (source === "staged")
    return (await changedFilesIn(dir)).filter(f => f.status[0] !== " " && f.status[0] !== "?").map(f => ({ ...f, status: `${f.status[0]} ` }));

  const files: ChangedFile[] = [];
  const entries = (await git(dir, "diff-tree", "-r", "-z", "--name-status", "--no-commit-id", "-M", "--root", source)).split("\0");
  for (let i = 0; i < entries.length; ++i) {
    const code = entries[i];
    if (!code)
      continue;
    const letter = code[0];
    if (letter === "R" || letter === "C") { //followed by the path it had, then the path it has
      const from = entries[++i];
      files.push({ path: entries[++i], status: `${letter} `, from });
    } else {
      files.push({ path: entries[++i], status: `${letter} ` });
    }
  }
  return files;
}

/** The version of a changed file: its status and its modification time. A diff only changes when one of them does */
async function fileVersion(dir: string, file: ChangedFile): Promise<string> {
  const modified = await stat(path.join(dir, file.path)).then(s => String(s.mtimeMs), () => "");
  return `${file.status} ${modified}`;
}

/** The diff of one changed file of one source of a folder. `knownVersion` is the version the caller got with its last
    diff: when the file hasn't changed since, `diff` is null and the caller keeps what it shows. A commit never changes */
export async function getChangedFileDiff(workspaceId: string, folder: string, file: string, source: ChangeSource, knownVersion = ""): Promise<{ version: string; diff: string | null }> {
  checkSource(source);
  const dir = await checkoutFolder(workspaceId, folder);
  const changed = (await filesOf(dir, source)).find(f => f.path === file);
  if (!changed)
    throw new Error(`${file} has no changes`);
  const isCommit = source !== "unstaged" && source !== "staged";
  const version = isCommit ? "commit" : await fileVersion(dir, changed);
  if (version === knownVersion)
    return { version, diff: null };
  //Both paths of a rename, so git shows it as one
  const paths = changed.from ? [changed.from, file] : [file];
  let diff: string;
  if (source === "unstaged" && changed.status === "??") {
    //A new file: git diff against /dev/null. It exits with 1 when there is a difference
    diff = await execFileAsync("git", ["diff", "--no-index", "--no-color", "--", "/dev/null", path.join(dir, file)], { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 })
      .then(({ stdout }) => stdout, (e: Error & { code?: number; stdout?: string }) => e.code === 1 ? e.stdout ?? "" : Promise.reject(e));
  } else if (source === "unstaged") {
    diff = await git(dir, "diff", "--no-color", "--no-ext-diff", "-M", "--", ...paths);
  } else if (source === "staged") {
    diff = await git(dir, "diff", "--cached", "--no-color", "--no-ext-diff", "-M", "--", ...paths);
  } else {
    diff = await git(dir, "show", "--format=", "--no-color", "--no-ext-diff", "-M", source, "--", ...paths);
  }
  return { version, diff: diff.length > maxDiffLength ? `${diff.slice(0, maxDiffLength)}\n… the diff is longer than ${maxDiffLength} characters and is cut` : diff };
}
