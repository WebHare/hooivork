/* Tests for a conversation's work locations: the git checkouts Claude lists (server/worklocations.ts), through the API
   and with real git repositories in a temporary folder. They run against a temporary data folder */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { createAPI } = await import("../src/server/api.ts");
const { addWorkLocation, listWorkLocations, removeWorkLocation } = await import("../src/server/worklocations.ts");

const api = createAPI({ conversations: {} as never, terminals: {} as never });

/** Add a Claude conversation to a workspace, and return its id */
async function addConversation(workspaceId: string): Promise<string> {
  const { updateState, getWorkspace, newConversationId } = await import("../src/server/state.ts");
  const id = newConversationId();
  await updateState(state => {
    getWorkspace(state, workspaceId).conversations.push({ id, name: "Test", sessionId: "", prompt: "", started: "2026-11-01T10:00:00.000Z", startFolder: home, cwd: home });
  });
  return id;
}

/** A git repository with one commit, and a worktree of it on a new branch. Returns both folders, resolved */
function makeRepository(name: string) {
  const repo = path.join(home, name);
  const worktree = path.join(home, `${name}-wt`);
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" }).toString();
  git(repo, "init", "-q");
  git(repo, "commit", "-q", "--allow-empty", "-m", "start");
  git(repo, "worktree", "add", "-q", "-b", "feature/temporary", worktree);
  return { repo: realpathSync(repo), worktree: realpathSync(worktree), git };
}

test("a git checkout that Claude lists is shown with its branch, and listing it again doesn't duplicate it", async () => {
  const { repo, worktree } = makeRepository("listed");
  const workspaceId = await api.addWorkspace({ title: "Listed", folders: [{ type: "folder", value: repo }] });
  const convId = await addConversation(workspaceId);
  assert.deepEqual(await listWorkLocations(workspaceId, convId), []);

  assert.equal(await addWorkLocation(workspaceId, convId, worktree), worktree);
  const subfolder = path.join(worktree, "sub");
  mkdirSync(subfolder);
  assert.equal(await addWorkLocation(workspaceId, convId, subfolder), worktree, "a folder inside the checkout lists the checkout");
  assert.equal(await addWorkLocation(workspaceId, convId, worktree), worktree);

  const locations = await listWorkLocations(workspaceId, convId);
  assert.equal(locations.length, 1);
  assert.deepEqual([locations[0].path, locations[0].branch, locations[0].missing], [worktree, "feature/temporary", false]);
  assert.ok(locations[0].added);
});

test("a checkout on a detached HEAD has no branch, and one that is gone is shown as missing", async () => {
  const { repo, worktree, git } = makeRepository("detached");
  const workspaceId = await api.addWorkspace({ title: "Detached", folders: [{ type: "folder", value: repo }] });
  const convId = await addConversation(workspaceId);
  git(worktree, "checkout", "-q", "--detach");
  await addWorkLocation(workspaceId, convId, worktree);
  assert.equal((await listWorkLocations(workspaceId, convId))[0].branch, "");

  rmSync(worktree, { recursive: true, force: true });
  assert.equal((await listWorkLocations(workspaceId, convId))[0].missing, true);
});

test("only git checkouts can be listed", async () => {
  const workspaceId = await api.addWorkspace({ title: "Plain", folders: [{ type: "folder", value: home }] });
  const convId = await addConversation(workspaceId);
  const plain = path.join(home, "plain-folder");
  mkdirSync(plain);
  await assert.rejects(addWorkLocation(workspaceId, convId, plain), /is not a git checkout/);
  await assert.rejects(addWorkLocation(workspaceId, convId, path.join(home, "nonexistent")), /is not a git checkout/);
  assert.deepEqual(await listWorkLocations(workspaceId, convId), []);
});

test("a work location can be removed, and its folder is kept", async () => {
  const { repo, worktree } = makeRepository("removed");
  const workspaceId = await api.addWorkspace({ title: "Removed", folders: [{ type: "folder", value: repo }] });
  const convId = await addConversation(workspaceId);
  await addWorkLocation(workspaceId, convId, worktree);
  await assert.rejects(api.removeWorkLocation({ workspaceId, convId, location: path.join(home, "other") }), /doesn't list/);

  await api.removeWorkLocation({ workspaceId, convId, location: worktree });
  assert.deepEqual(await listWorkLocations(workspaceId, convId), []);
  assert.ok(existsSync(worktree), "the folder itself is not deleted");
});

test("Claude's add_work_location tool is allowed without asking", async () => {
  const { allowedTools } = await import("../src/server/tools.ts");
  assert.ok(allowedTools.has("mcp__hooivork__add_work_location"));
});

test("work locations belong to a conversation: the others don't list them, but their changes may be looked at", async () => {
  const { repo, worktree } = makeRepository("owned");
  const workspaceId = await api.addWorkspace({ title: "Owned", folders: [{ type: "folder", value: repo }] });
  const first = await addConversation(workspaceId);
  const second = await addConversation(workspaceId);
  await addWorkLocation(workspaceId, first, worktree);

  assert.deepEqual((await api.listFolders({ workspaceId, convId: first })).map(f => f.kind), ["primary", "worktree"]);
  assert.deepEqual((await api.listFolders({ workspaceId, convId: second })).map(f => f.kind), ["primary"]);
  assert.deepEqual((await listWorkLocations(workspaceId)).map(l => l.path), [worktree], "without a conversation: all of them");
  await assert.rejects(removeWorkLocation(workspaceId, second, worktree), /doesn't list/);
});
