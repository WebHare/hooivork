/* The update indicator in the toolbar: how Hooivork's own git checkout compares to its main branch (see "The update
   indicator" in doc/ui.md).

   Only when Hooivork runs from a git checkout of its own (not from an npm package, or from a folder inside some other
   repository). When its origin is GitHub's WebHare/hooivork, the main branch is fetched every now and then from the
   public HTTPS URL, also when the checkout uses SSH: without credential helpers, password prompts or SSH, so it simply
   fails when that repository isn't public. Other origins aren't fetched: the state compares with what was fetched
   last by hand. */

import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { UpdateCommit, UpdateState, UpdateStatus } from "../shared/updates.ts";

const execFileAsync = promisify(execFile);

/** The public URL of Hooivork's repository, fetched when the checkout's origin is it */
export const publicRepoUrl = "https://github.com/WebHare/hooivork.git";
/** The folder Hooivork runs from: the root of its sources (or of the npm package) */
const ownDir = fileURLToPath(new URL("../..", import.meta.url));
/** How many commits and changed files the status lists (it counts all of them) */
const listLimit = 20;

/** Whether a remote URL is GitHub's WebHare/hooivork, over HTTPS or SSH */
export function isPublicRepo(url: string): boolean {
  return /^(?:(?:https?|ssh|git):\/\/)?(?:[^@/]+@)?github\.com[:/]WebHare\/hooivork(?:\.git)?\/?$/i.test(url.trim());
}

/** Run git in a folder. Never prompts for anything, and doesn't take the index lock for `git status` */
async function git(dir: string, args: string[], timeout = 30_000): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", dir, "--no-optional-locks", ...args], {
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GCM_INTERACTIVE: "never" }
  });
  return stdout;
}

/** The folder of the checkout Hooivork runs from, null when it doesn't run from a checkout of its own */
export async function findCheckout(dir = ownDir): Promise<string | null> {
  try {
    const top = (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
    const [realTop, realDir] = await Promise.all([realpath(top), realpath(dir)]);
    return realTop === realDir ? realTop : null; //eg. an npm package inside some other repository
  } catch {
    return null;
  }
}

/** Fetch the main branch from the public URL into origin/main. No credential helpers or prompts: a repository that
    isn't public fails */
async function fetchMain(dir: string, url: string) {
  await git(dir, [
    "-c", "credential.helper=", "-c", "credential.https://github.com.helper=", "-c", "core.askPass=", "-c", "credential.interactive=never",
    "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", url, "+refs/heads/main:refs/remotes/origin/main"
  ], 120_000);
}

async function commits(dir: string, range: string[]): Promise<{ list: UpdateCommit[]; count: number }> {
  const [log, count] = await Promise.all([
    git(dir, ["log", `-n${listLimit}`, "--format=%h%x1f%s%x1f%cI%x1e", ...range]),
    git(dir, ["rev-list", "--count", ...range])
  ]);
  const list = log.split("\x1e").map(record => record.trim()).filter(Boolean).map(record => {
    const [id, subject, date] = record.split("\x1f");
    return { id, subject, date };
  });
  return { list, count: Number(count.trim()) || 0 };
}

/** Whether the commits the checkout is behind on bring nothing new: they're all merge commits, and the main branch has
    the same files as the commit the checkout has in common with it. That's what merging a pull request for the
    checkout's own commits leaves (eg. after an automerge on GitHub, which can't fast-forward) */
async function onlyEmptyMerges(dir: string, main: string): Promise<boolean> {
  try {
    const [plain, base] = await Promise.all([
      git(dir, ["rev-list", "--count", "--no-merges", main, "--not", "HEAD"]),
      git(dir, ["merge-base", "HEAD", main])
    ]);
    if (Number(plain.trim()) !== 0 || !base.trim())
      return false;
    const trees = (await git(dir, ["rev-parse", `${main}^{tree}`, `${base.trim()}^{tree}`])).trim().split(/\s+/);
    return trees.length === 2 && trees[0] === trees[1];
  } catch {
    return false;
  }
}

/** The state of a checkout compared with its main branch. Doesn't fetch */
export async function checkStatus(dir: string): Promise<Omit<UpdateStatus, "fetchUrl" | "fetched" | "fetchError">> {
  const [branch, head, origin, refs, status] = await Promise.all([
    git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).then(out => out.trim(), () => ""),
    git(dir, ["rev-parse", "--short", "HEAD"]).then(out => out.trim(), () => ""),
    git(dir, ["remote", "get-url", "origin"]).then(out => out.trim(), () => ""),
    git(dir, ["for-each-ref", "--format=%(refname)", "refs/remotes"]),
    git(dir, ["status", "--porcelain=v1", "--untracked-files=normal"])
  ]);
  //The main branches of all remotes. The one of origin is the one updates come from
  const mains = refs.split("\n").map(ref => ref.trim()).filter(ref => /^refs\/remotes\/[^/]+\/(main|master)$/.test(ref)).map(ref => ref.slice("refs/remotes/".length));
  const main = ["origin/main", "origin/master"].find(ref => mains.includes(ref)) ?? mains[0] ?? "";
  const noCommits = { list: [], count: 0 };
  let [behind, unmerged] = head && main
    ? await Promise.all([commits(dir, [main, "--not", "HEAD"]), commits(dir, ["HEAD", "--not", ...mains])])
    : [noCommits, noCommits];
  if (behind.count && await onlyEmptyMerges(dir, main))
    behind = noCommits; //only the merge commits of what the checkout already has: not an update
  const changed = status.split("\n").filter(line => line.trim());

  const state: UpdateState = behind.count ? "updates" : changed.length ? "dirty" : unmerged.count ? "unmerged" : "uptodate";
  return {
    state,
    dir,
    branch,
    head,
    origin,
    main,
    behind: behind.list,
    behindCount: behind.count,
    unmerged: unmerged.list,
    unmergedCount: unmerged.count,
    changed: changed.slice(0, listLimit),
    changedCount: changed.length,
    checked: new Date().toISOString()
  };
}

export interface UpdateMonitorOptions {
  /** The folder Hooivork runs from (the tests use another one) */
  dir?: string;
  /** Where to fetch the main branch from, given the origin's URL. Default: the public URL for GitHub's
      WebHare/hooivork, nothing for any other origin */
  fetchUrlFor?: (origin: string) => string;
  /** How often to look at the checkout, and how often to fetch */
  checkIntervalMs?: number;
  fetchIntervalMs?: number;
}

/** Keeps the update status of Hooivork's own checkout. Emits "changed" (UpdateStatus) when it changed */
export class UpdateMonitor extends EventEmitter {
  private dir: string;
  private fetchUrlFor: (origin: string) => string;
  private checkIntervalMs: number;
  private fetchIntervalMs: number;
  private checkout: Promise<string | null> | null = null;
  private status: UpdateStatus | null = null;
  private fetched = "";
  private fetchError = "";
  private lastFetch = 0;
  private running: Promise<UpdateStatus | null> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(options: UpdateMonitorOptions = {}) {
    super();
    this.dir = options.dir ?? ownDir;
    this.fetchUrlFor = options.fetchUrlFor ?? (origin => isPublicRepo(origin) ? publicRepoUrl : "");
    this.checkIntervalMs = options.checkIntervalMs ?? 60_000;
    this.fetchIntervalMs = options.fetchIntervalMs ?? 30 * 60_000;
  }

  /** The latest status, null when Hooivork doesn't run from a git checkout (or before the first check) */
  get current(): UpdateStatus | null {
    return this.status;
  }

  start() {
    void this.refresh();
  }

  stop() {
    this.stopped = true;
    if (this.timer)
      clearTimeout(this.timer);
  }

  /** Look at the checkout now, and fetch first when that's due (or `fetch` asks for it and the last fetch is more than
      a minute ago). One check at a time: a refresh while one runs gets that one's result */
  refresh({ fetch = false } = {}): Promise<UpdateStatus | null> {
    this.running ??= this.check(fetch).finally(() => this.running = null);
    return this.running;
  }

  private async check(forceFetch: boolean): Promise<UpdateStatus | null> {
    try {
      this.checkout ??= findCheckout(this.dir);
      const dir = await this.checkout;
      if (!dir)
        return null; //not a checkout: nothing to show, and nothing to check again

      const origin = await git(dir, ["remote", "get-url", "origin"]).then(out => out.trim(), () => "");
      const fetchUrl = this.fetchUrlFor(origin);
      const sinceFetch = Date.now() - this.lastFetch;
      if (fetchUrl && (sinceFetch >= this.fetchIntervalMs || (forceFetch && sinceFetch >= 60_000))) {
        this.lastFetch = Date.now();
        try {
          await fetchMain(dir, fetchUrl);
          this.fetched = new Date().toISOString();
          this.fetchError = "";
        } catch (e) {
          this.fetchError = ((e as { stderr?: string }).stderr || (e as Error).message).trim();
        }
      }

      const status: UpdateStatus = { ...await checkStatus(dir), fetchUrl, fetched: this.fetched, fetchError: this.fetchError };
      const { checked: _new, ...compare } = status;
      const { checked: _old, ...previous } = this.status ?? { checked: "" };
      this.status = status;
      if (JSON.stringify(compare) !== JSON.stringify(previous))
        this.emit("changed", status);
      this.schedule();
      return status;
    } catch (e) {
      console.error(`Cannot check for updates: ${(e as Error).message}`);
      this.schedule();
      return this.status;
    }
  }

  private schedule() {
    if (this.stopped)
      return;
    if (this.timer)
      clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, this.checkIntervalMs);
    this.timer.unref();
  }
}
