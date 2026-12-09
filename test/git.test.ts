/* Tests for the folders of a workspace and what changed in their git checkouts (server/folders.ts, server/git.ts),
   through the API with real git repositories in a temporary folder. They run against a temporary data folder */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { createAPI } = await import("../src/server/api.ts");
const { addWorkLocation } = await import("../src/server/worklocations.ts");
const { shortenHome } = await import("../src/server/folders.ts");

const api = createAPI({ conversations: {} as never, terminals: {} as never });

/** The diff text of a file (the API answers with its version too) */
async function diffOf(args: { workspaceId: string; folder: string; file: string; source?: string }) {
  return (await api.getChangedFileDiff({ ...args, source: args.source ?? "unstaged" })).diff ?? "";
}

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-C", cwd, "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" }).toString();
}

/** A checkout with one committed file, a.txt. Returns it resolved */
/** Add a Claude conversation to a workspace, and return its id */
async function addConversation(workspaceId: string): Promise<string> {
  const { updateState, getWorkspace, newConversationId } = await import("../src/server/state.ts");
  const id = newConversationId();
  await updateState(state => {
    getWorkspace(state, workspaceId).conversations.push({ id, name: "Test", sessionId: "", prompt: "", started: "2026-11-01T10:00:00.000Z", startFolder: home, cwd: home });
  });
  return id;
}

function makeCheckout(name: string) {
  const dir = path.join(home, name);
  mkdirSync(dir);
  git(dir, "init", "-q");
  writeFileSync(path.join(dir, "a.txt"), "one\ntwo\nthree\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "start");
  return realpathSync(dir);
}

test("the folders of a workspace are listed with their kind, and whether they are checkouts", async () => {
  const project = makeCheckout("listed");
  const plain = path.join(home, "plain");
  mkdirSync(plain);
  const worktree = path.join(home, "listed-wt");
  git(project, "worktree", "add", "-q", "-b", "temporary", worktree);
  const workspaceId = await api.addWorkspace({ title: "Listed", folders: [{ type: "folder", value: project }, { type: "folder", value: plain }] });
  const convId = await addConversation(workspaceId);
  await addWorkLocation(workspaceId, convId, worktree);

  const rows = await api.listFolders({ workspaceId, convId });
  assert.deepEqual(rows.map(r => [r.id, r.kind, r.checkout, r.error]), [
    [project, "primary", true, ""],
    [plain, "folder", false, ""],
    [realpathSync(worktree), "worktree", true, ""]
  ]);
});

test("a folder that isn't a checkout but holds checkouts lists those instead", async () => {
  const modules = path.join(home, "modules");
  mkdirSync(modules);
  const first = makeCheckout("modules/beta");
  const second = makeCheckout("modules/alpha");
  mkdirSync(path.join(modules, "notes")); //not a checkout: left out
  mkdirSync(path.join(modules, "beta", "nested")); //deeper than one level: not looked at
  git(path.join(modules, "beta", "nested"), "init", "-q");
  const workspaceId = await api.addWorkspace({ title: "Modules", folders: [{ type: "folder", value: realpathSync(modules) }] });

  const rows = await api.listFolders({ workspaceId });
  assert.deepEqual(rows.map(r => [r.id, r.kind, r.checkout]), [
    [second, "primary", true],
    [first, "primary", true]
  ]);
  assert.deepEqual((await api.getCommitList({ workspaceId, folder: second })).commits, []); //its changes can be shown (no origin/main: no commits)
});

test("the changed files of a checkout, and their diffs", async () => {
  const project = makeCheckout("changes");
  const workspaceId = await api.addWorkspace({ title: "Changes", folders: [{ type: "folder", value: project }] });

  writeFileSync(path.join(project, "a.txt"), "one\nTWO\nthree\n"); //changed
  writeFileSync(path.join(project, "new.txt"), "fresh\n"); //untracked
  writeFileSync(path.join(project, "staged.txt"), "staged\n");
  git(project, "add", "staged.txt");
  git(project, "mv", "a.txt", "moved.txt"); //a rename is one change, not two
  writeFileSync(path.join(project, "moved.txt"), "one\nTWO\nthree\n"); //and changed again in the working tree

  const unstaged = await api.getChangedFiles({ workspaceId, folder: project, source: "unstaged" });
  assert.deepEqual(unstaged.map(f => [f.path, f.status]).sort(), [["moved.txt", " M"], ["new.txt", "??"]].sort());
  const staged = await api.getChangedFiles({ workspaceId, folder: project, source: "staged" });
  assert.deepEqual(staged.map(f => [f.path, f.status, f.from]).sort(), [["moved.txt", "R ", "a.txt"], ["staged.txt", "A ", undefined]].sort());

  const renamed = await diffOf({ workspaceId, folder: project, file: "moved.txt" });
  assert.match(renamed, /-two/);
  assert.match(renamed, /\+TWO/);
  assert.match(await diffOf({ workspaceId, folder: project, file: "new.txt" }), /\+fresh/);
  assert.match(await diffOf({ workspaceId, folder: project, file: "staged.txt", source: "staged" }), /\+staged/);
  await assert.rejects(diffOf({ workspaceId, folder: project, file: "staged.txt" }), /has no changes/, "the unstaged changes don't include the staged file");
});

test("a checkout without a commit shows its files as new", async () => {
  const dir = path.join(home, "no-commit");
  mkdirSync(dir);
  git(dir, "init", "-q");
  writeFileSync(path.join(dir, "first.txt"), "hello\n");
  const workspaceId = await api.addWorkspace({ title: "No commit", folders: [{ type: "folder", value: realpathSync(dir) }] });
  assert.deepEqual((await api.getChangedFiles({ workspaceId, folder: realpathSync(dir), source: "unstaged" })).map(f => f.path), ["first.txt"]);
  assert.match(await diffOf({ workspaceId, folder: realpathSync(dir), file: "first.txt" }), /\+hello/);
});

test("only the workspace's checkouts and their changed files are looked at", async () => {
  const project = makeCheckout("guarded");
  const plain = path.join(home, "guarded-plain");
  mkdirSync(plain);
  const workspaceId = await api.addWorkspace({ title: "Guarded", folders: [{ type: "folder", value: project }, { type: "folder", value: plain }] });
  writeFileSync(path.join(project, "a.txt"), "changed\n");

  await assert.rejects(api.getChangedFiles({ workspaceId, folder: home, source: "unstaged" }), /isn't one of the workspace's folders/);
  await assert.rejects(api.getChangedFiles({ workspaceId, folder: plain, source: "unstaged" }), /is not a git checkout/);
  await assert.rejects(api.getChangedFileDiff({ workspaceId, folder: project, file: "../../../etc/passwd", source: "unstaged" }), /has no changes/);
  await assert.rejects(api.getChangedFileDiff({ workspaceId, folder: project, file: "unchanged-file", source: "unstaged" }), /has no changes/);
  await assert.rejects(api.getChangedFiles({ workspaceId, folder: project, source: "HEAD" }), /is not unstaged, staged or a commit/);
  await assert.rejects(api.getChangedFileDiff({ workspaceId, folder: project, file: "a.txt", source: "--output=/tmp/x" }), /is not unstaged, staged or a commit/);
});

test("a checkout listed for a conversation can be looked into, also without naming the conversation", async () => {
  const project = makeCheckout("by-conv");
  const worktree = path.join(home, "by-conv-wt");
  git(project, "worktree", "add", "-q", "-b", "by-conv", worktree);
  const workspaceId = await api.addWorkspace({ title: "By conversation", folders: [{ type: "folder", value: project }] });
  await addWorkLocation(workspaceId, await addConversation(workspaceId), worktree);
  assert.ok((await api.listFolders({ workspaceId })).some(f => f.kind === "worktree" && f.checkout));
  assert.equal((await api.getCommitList({ workspaceId, folder: realpathSync(worktree) })).unstaged, false);
});

test("a checkout can be listed by hand: it must be an absolute path of a git checkout", async () => {
  const project = makeCheckout("by-hand");
  const worktree = path.join(home, "by-hand-wt");
  git(project, "worktree", "add", "-q", "-b", "by-hand", worktree);
  const plain = path.join(home, "by-hand-plain");
  mkdirSync(plain);
  const workspaceId = await api.addWorkspace({ title: "By hand", folders: [{ type: "folder", value: project }] });
  const convId = await addConversation(workspaceId);

  await assert.rejects(api.addWorkLocation({ workspaceId, convId, folder: "relative/path" }), /absolute folder/);
  await assert.rejects(api.addWorkLocation({ workspaceId, convId, folder: plain }), /is not a git checkout/);
  await api.addWorkLocation({ workspaceId, convId, folder: worktree });
  assert.deepEqual((await api.listFolders({ workspaceId, convId })).filter(f => f.kind === "worktree").map(f => f.id), [realpathSync(worktree)]);
});

test("a file's diff is only sent again when the file changed since the version the caller has", async () => {
  const project = makeCheckout("versions");
  const workspaceId = await api.addWorkspace({ title: "Versions", folders: [{ type: "folder", value: project }] });
  writeFileSync(path.join(project, "a.txt"), "changed once\n");

  const first = await api.getChangedFileDiff({ workspaceId, folder: project, file: "a.txt", source: "unstaged" });
  assert.match(first.diff ?? "", /\+changed once/);
  assert.deepEqual(await api.getChangedFileDiff({ workspaceId, folder: project, file: "a.txt", source: "unstaged", version: first.version }), { version: first.version, diff: null }, "unchanged: no diff is sent");

  writeFileSync(path.join(project, "a.txt"), "changed twice\n");
  utimesSync(path.join(project, "a.txt"), new Date(), new Date(Date.now() + 5000)); //a later modification time
  const second = await api.getChangedFileDiff({ workspaceId, folder: project, file: "a.txt", source: "unstaged", version: first.version });
  assert.notEqual(second.version, first.version);
  assert.match(second.diff ?? "", /\+changed twice/);
});

test("the commits since origin/main, and the changes of a commit", async () => {
  const project = makeCheckout("commits");
  git(project, "update-ref", "refs/remotes/origin/main", "HEAD"); //the branch left origin/main at "start"
  writeFileSync(path.join(project, "b.txt"), "bee\n");
  git(project, "add", "b.txt");
  git(project, "commit", "-q", "-m", "add b");
  const addB = git(project, "rev-parse", "HEAD").trim();
  writeFileSync(path.join(project, "a.txt"), "one\nTWO\nthree\n");
  git(project, "commit", "-q", "-am", "change a");
  const workspaceId = await api.addWorkspace({ title: "Commits", folders: [{ type: "folder", value: project }] });

  const clean = await api.getCommitList({ workspaceId, folder: project });
  assert.deepEqual(clean.commits.map(c => c.subject), ["change a", "add b"], "newest first, up to origin/main");
  assert.equal(clean.commits[1].id, addB);
  assert.deepEqual([clean.unstaged, clean.staged], [false, false]);

  writeFileSync(path.join(project, "a.txt"), "one\nTWO\nthree\nfour\n"); //unstaged
  writeFileSync(path.join(project, "staged.txt"), "staged\n");
  git(project, "add", "staged.txt");
  const changed = await api.getCommitList({ workspaceId, folder: project });
  assert.deepEqual([changed.unstaged, changed.staged], [true, true]);
  assert.equal(changed.commits.length, 2, "the changes are not commits");

  assert.deepEqual((await api.getChangedFiles({ workspaceId, folder: project, source: addB })).map(f => [f.path, f.status]), [["b.txt", "A "]]);
  assert.match(await diffOf({ workspaceId, folder: project, file: "b.txt", source: addB }), /\+bee/);
  assert.deepEqual((await api.getChangedFiles({ workspaceId, folder: project, source: "unstaged" })).map(f => [f.path, f.status]), [["a.txt", " M"]]);
  assert.deepEqual((await api.getChangedFiles({ workspaceId, folder: project, source: "staged" })).map(f => [f.path, f.status]), [["staged.txt", "A "]]);
});

test("the commit list is empty when origin/main is missing or the checkout is on it", async () => {
  const project = makeCheckout("no-main");
  const workspaceId = await api.addWorkspace({ title: "No main", folders: [{ type: "folder", value: project }] });
  assert.deepEqual((await api.getCommitList({ workspaceId, folder: project })).commits, [], "no origin/main: nothing to list back to");

  git(project, "update-ref", "refs/remotes/origin/master", "HEAD");
  assert.deepEqual((await api.getCommitList({ workspaceId, folder: project })).commits, [], "on origin/master: no commits since it");
});

test("a checkout without a commit has no commit list", async () => {
  const dir = path.join(home, "empty-list");
  mkdirSync(dir);
  git(dir, "init", "-q");
  writeFileSync(path.join(dir, "first.txt"), "hello\n");
  const workspaceId = await api.addWorkspace({ title: "Empty list", folders: [{ type: "folder", value: realpathSync(dir) }] });
  const list = await api.getCommitList({ workspaceId, folder: realpathSync(dir) });
  assert.deepEqual([list.unstaged, list.staged, list.commits], [true, false, []]);
});

test("a folder in the home folder is shown with ~", () => {
  assert.equal(shortenHome("/Users/me", "/Users/me"), "~");
  assert.equal(shortenHome("/Users/me/projects/x", "/Users/me"), "~/projects/x");
  assert.equal(shortenHome("/Users/meself/x", "/Users/me"), "/Users/meself/x");
  assert.equal(shortenHome("/opt/x", "/Users/me"), "/opt/x");
  assert.equal(shortenHome("folder:x", "/Users/me"), "folder:x");
});
