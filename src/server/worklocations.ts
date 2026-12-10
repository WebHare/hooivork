/* A conversation's work locations: the git checkouts Claude makes for its own temporary work (eg. with
   `git worktree add`). Claude lists one with its add_work_location tool (tools.ts) right after it creates it, and the
   folder list of the conversation shows them (see "Work locations" in doc/ui.md). Only the list changes: nothing on
   disk is created or deleted. */

import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import { getConversation, getWorkspace, readState, updateState, type WorkLocation } from "./state.ts";

const execFileAsync = promisify(execFile);

export interface WorkLocationInfo extends WorkLocation {
  /** The folder is gone, eg. the worktree was removed */
  missing: boolean;
}

async function git(dir: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", dir, ...args], { timeout: 15_000 });
  return stdout.trim();
}

/** The work locations of a conversation, in the order they were listed. Without a conversation: those of all the
    workspace's conversations (each checkout once), which are the ones its changes may be looked at in (see git.ts) */
export async function listWorkLocations(workspaceId: string, convId?: string): Promise<WorkLocationInfo[]> {
  const state = await readState();
  const workspace = getWorkspace(state, workspaceId);
  const conversations = convId ? [getConversation(state, workspaceId, convId)] : workspace.conversations;
  const locations = conversations.flatMap(c => c.workLocations ?? []).filter((l, index, all) => all.findIndex(o => o.path === l.path) === index);
  return await Promise.all(locations.map(async location => ({
    ...location,
    missing: !await stat(location.path).then(() => true, () => false)
  })));
}

/** List the git checkout that `folder` is in (its top folder, so a subfolder lists the checkout) for a conversation.
    Listing one that is listed already only updates its branch. Returns the top folder */
export async function addWorkLocation(workspaceId: string, convId: string, folder: string): Promise<string> {
  let top: string;
  try {
    top = await git(folder, "rev-parse", "--show-toplevel");
  } catch {
    throw new Error(`${folder} is not a git checkout (or it doesn't exist)`);
  }
  const branch = await git(top, "symbolic-ref", "--short", "-q", "HEAD").catch(() => ""); //fails when detached
  await updateState(state => {
    const locations = (getConversation(state, workspaceId, convId).workLocations ??= []);
    const listed = locations.find(location => location.path === top);
    if (listed)
      listed.branch = branch;
    else
      locations.push({ path: top, branch, added: new Date().toISOString() });
  });
  return top;
}

/** Forget a work location. Its folder is kept */
export async function removeWorkLocation(workspaceId: string, convId: string, location: string): Promise<void> {
  await updateState(state => {
    const conv = getConversation(state, workspaceId, convId);
    const locations = conv.workLocations ?? [];
    if (!locations.some(l => l.path === location))
      throw new Error(`The conversation doesn't list ${location}`);
    conv.workLocations = locations.filter(l => l.path !== location);
  });
}
