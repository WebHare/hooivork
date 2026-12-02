/* Tests for a workspace's work locations: the git checkouts Claude lists (server/worklocations.ts), through the API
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
const { addWorkLocation } = await import("../src/server/worklocations.ts");

const api = createAPI({ conversations: {} as never, terminals: {} as never });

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
  const taskId = await api.addTask({ title: "Listed", folders: [{ type: "folder", value: repo }] });
  assert.deepEqual(await api.listWorkLocations({ taskId }), []);

  assert.equal(await addWorkLocation(taskId, worktree), worktree);
  const subfolder = path.join(worktree, "sub");
  mkdirSync(subfolder);
  assert.equal(await addWorkLocation(taskId, subfolder), worktree, "a folder inside the checkout lists the checkout");
  assert.equal(await addWorkLocation(taskId, worktree), worktree);

  const locations = await api.listWorkLocations({ taskId });
  assert.equal(locations.length, 1);
  assert.deepEqual([locations[0].path, locations[0].branch, locations[0].missing], [worktree, "feature/temporary", false]);
  assert.ok(locations[0].added);
});

test("a checkout on a detached HEAD has no branch, and one that is gone is shown as missing", async () => {
  const { repo, worktree, git } = makeRepository("detached");
  const taskId = await api.addTask({ title: "Detached", folders: [{ type: "folder", value: repo }] });
  git(worktree, "checkout", "-q", "--detach");
  await addWorkLocation(taskId, worktree);
  assert.equal((await api.listWorkLocations({ taskId }))[0].branch, "");

  rmSync(worktree, { recursive: true, force: true });
  assert.equal((await api.listWorkLocations({ taskId }))[0].missing, true);
});

test("only git checkouts can be listed", async () => {
  const taskId = await api.addTask({ title: "Plain", folders: [{ type: "folder", value: home }] });
  const plain = path.join(home, "plain-folder");
  mkdirSync(plain);
  await assert.rejects(addWorkLocation(taskId, plain), /is not a git checkout/);
  await assert.rejects(addWorkLocation(taskId, path.join(home, "nonexistent")), /is not a git checkout/);
  assert.deepEqual(await api.listWorkLocations({ taskId }), []);
});

test("a work location can be removed, and its folder is kept", async () => {
  const { repo, worktree } = makeRepository("removed");
  const taskId = await api.addTask({ title: "Removed", folders: [{ type: "folder", value: repo }] });
  await addWorkLocation(taskId, worktree);
  await assert.rejects(api.removeWorkLocation({ taskId, location: path.join(home, "other") }), /doesn't list/);

  await api.removeWorkLocation({ taskId, location: worktree });
  assert.deepEqual(await api.listWorkLocations({ taskId }), []);
  assert.ok(existsSync(worktree), "the folder itself is not deleted");
});

test("Claude's add_work_location tool is allowed without asking", async () => {
  const { allowedTools } = await import("../src/server/tools.ts");
  assert.ok(allowedTools.has("mcp__hooivork__add_work_location"));
});
