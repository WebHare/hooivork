/* A workspace's work locations: the git checkouts Claude makes for the workspace's own temporary work (eg. with
   `git worktree add`). Claude lists one with its add_work_location tool (tools.ts) right after it creates it, and the
   workspace's properties show the list (see "Work locations" in doc/ui.md). Only the list changes: nothing on disk is
   created or deleted. */

import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import { getTask, readState, updateState, type WorkLocation } from "./state.ts";

const execFileAsync = promisify(execFile);

export interface WorkLocationInfo extends WorkLocation {
  /** The folder is gone, eg. the worktree was removed */
  missing: boolean;
}

async function git(dir: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", dir, ...args], { timeout: 15_000 });
  return stdout.trim();
}

/** The work locations of a task, in the order they were listed */
export async function listWorkLocations(taskId: string): Promise<WorkLocationInfo[]> {
  const locations = getTask(await readState(), taskId).workLocations ?? [];
  return await Promise.all(locations.map(async location => ({
    ...location,
    missing: !await stat(location.path).then(() => true, () => false)
  })));
}

/** List the git checkout that `folder` is in (its top folder, so a subfolder lists the checkout). Listing one that is
    listed already only updates its branch. Returns the top folder */
export async function addWorkLocation(taskId: string, folder: string): Promise<string> {
  let top: string;
  try {
    top = await git(folder, "rev-parse", "--show-toplevel");
  } catch {
    throw new Error(`${folder} is not a git checkout (or it doesn't exist)`);
  }
  const branch = await git(top, "symbolic-ref", "--short", "-q", "HEAD").catch(() => ""); //fails when detached
  await updateState(state => {
    const task = getTask(state, taskId);
    const locations = (task.workLocations ??= []);
    const listed = locations.find(location => location.path === top);
    if (listed)
      listed.branch = branch;
    else
      locations.push({ path: top, branch, added: new Date().toISOString() });
  });
  return top;
}

/** Forget a work location. Its folder is kept */
export async function removeWorkLocation(taskId: string, location: string): Promise<void> {
  await updateState(state => {
    const task = getTask(state, taskId);
    const locations = task.workLocations ?? [];
    if (!locations.some(l => l.path === location))
      throw new Error(`The workspace doesn't list ${location}`);
    task.workLocations = locations.filter(l => l.path !== location);
  });
}
