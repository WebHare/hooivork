/* Tests for the WebHare plugin's platform folders in the workspace dialog: the main checkout, an existing worktree in
   .claude/worktrees and a new one (created when the workspace stores it). A fake `wh` points at a temporary git checkout */

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const plugins = await import("../src/server/plugins.ts");
const { createAPI } = await import("../src/server/api.ts");

const api = createAPI({ conversations: {} as never, terminals: {} as never });

/** A git checkout called "platform", and a fake wh that reports it as the WebHare root */
const checkout = path.join(home, "platform");
mkdirSync(checkout);
const git = (...args: string[]) => execFileSync("git", ["-C", checkout, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { encoding: "utf8" });
git("init", "-q", "-b", "main");
git("commit", "-q", "--allow-empty", "-m", "init");
const wh = path.join(home, "fake-wh");
writeFileSync(wh, `#!/bin/sh\ncase "$1" in\n  getrootdir) echo "${checkout}" ;;\n  getmodulelist) echo "" ;;\n  *) echo "unexpected $*" >&2; exit 1 ;;\nesac\n`);
chmodSync(wh, 0o755);

await plugins.loadPlugins({ port: 0, host: "", plugins: {} });
await plugins.updatePlugin("webhare", { enabled: true, settings: { command: [wh] } });

test("the platform folders are one group in the workspace dialog", async () => {
  const types = await api.getWorkFolderTypes();
  const platform = types.filter(t => t.group === "webhare-platform");
  assert.deepEqual(platform.map(t => [t.type, t.title]), [
    ["webhare:platform", "Main checkout"],
    ["webhare:worktree", "Existing worktree"],
    ["webhare:newworktree", "New worktree"]
  ]);
  assert.ok(platform.every(t => t.groupTitle === "WebHare platform"));
  assert.equal(types.find(t => t.type === "folder")!.group, "");
});

test("the main checkout is the platform checkout", async () => {
  const [folder] = await api.resolveFolders({ folders: [{ type: "webhare:platform", value: "" }] });
  assert.equal(folder.error, "");
  assert.equal(folder.path, checkout);
});

test("a new worktree resolves to its planned folder without creating it", async () => {
  const [folder] = await api.resolveFolders({ folders: [{ type: "webhare:newworktree", value: "feat" }] });
  assert.equal(folder.error, "");
  assert.equal(folder.path, path.join(checkout, ".claude", "worktrees", "feat"));
  assert.ok(!existsSync(folder.path), "the dialog only previews it");
});

test("an invalid worktree name is refused", async () => {
  for (const value of ["../escape", "a/b", ".hidden", "x..y"]) {
    const [folder] = await api.resolveFolders({ folders: [{ type: "webhare:newworktree", value }] });
    assert.match(folder.error, /Invalid worktree name/, `'${value}' should be refused`);
  }
  await assert.rejects(api.resolveFolders({ folders: [{ type: "webhare:newworktree", value: "" }] }), /is required/);
  await assert.rejects(api.addWorkspace({ title: "Bad", folders: [{ type: "webhare:newworktree", value: "../escape" }] }), /Invalid worktree name/);
});

test("storing a workspace with a new worktree creates it on a new branch, once", async () => {
  const workspaceId = await api.addWorkspace({ title: "Feature", folders: [{ type: "webhare:newworktree", value: "feat" }] });
  const dir = path.join(checkout, ".claude", "worktrees", "feat");
  assert.ok(existsSync(path.join(dir, ".git")), "it is a git checkout");
  assert.match(git("branch", "--list", "worktree-feat"), /worktree-feat/);

  await assert.rejects(api.addWorkspace({ title: "Again", folders: [{ type: "webhare:newworktree", value: "feat" }] }), /already exists/);

  //Changing the title of the workspace doesn't prepare its folder again
  await api.updateWorkspace({ workspaceId, title: "Feature (renamed)", folders: [{ type: "webhare:newworktree", value: "feat" }] });
  assert.equal((await api.getWorkspace({ workspaceId })).title, "Feature (renamed)");
});

test("an existing worktree is one of the choices: the git checkouts in .claude/worktrees", async () => {
  mkdirSync(path.join(checkout, ".claude", "worktrees", "not-a-checkout"), { recursive: true });
  const worktrees = (await api.getWorkFolderTypes()).find(t => t.type === "webhare:worktree")!;
  assert.deepEqual(worktrees.options.map(o => o.value), ["feat"]);
  assert.equal(worktrees.error, "");

  const [found] = await api.resolveFolders({ folders: [{ type: "webhare:worktree", value: "feat" }] });
  assert.equal(found.error, "");
  assert.equal(found.path, path.join(checkout, ".claude", "worktrees", "feat"));

  const [missing] = await api.resolveFolders({ folders: [{ type: "webhare:worktree", value: "gone" }] });
  assert.match(missing.error, /doesn't exist/);
});

test("the main checkout is still stored and resolved as before", async () => {
  const workspaceId = await api.addWorkspace({ title: "Main", folders: [{ type: "webhare:platform", value: "" }] });
  const workspace = await api.getWorkspace({ workspaceId });
  assert.equal(workspace.workFolderPath, checkout);
});
