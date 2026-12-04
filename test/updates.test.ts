/* Tests for the update indicator's status of Hooivork's own checkout (server/updates.ts), with real git repositories
   in a temporary folder */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { checkStatus, findCheckout, isPublicRepo, UpdateMonitor } from "../src/server/updates.ts";

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "hooivork-updates-")));
after(() => rmSync(root, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-C", cwd, "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" }).toString();
}

function commit(dir: string, file: string, message: string) {
  writeFileSync(path.join(dir, file), message);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", message);
}

/** An upstream repository with one commit on main, a bare copy of it that plays the remote, and a clone of that */
function setup(name: string) {
  const work = path.join(root, `${name}-upstream`);
  mkdirSync(work);
  git(work, "init", "-q", "-b", "main");
  commit(work, "a.txt", "start");
  const bare = path.join(root, `${name}.git`);
  git(root, "clone", "-q", "--bare", work, bare);
  git(work, "remote", "add", "origin", bare);
  const clone = path.join(root, name);
  git(root, "clone", "-q", bare, clone);
  return { work, bare, clone };
}

test("recognises GitHub's WebHare/hooivork over HTTPS and SSH", () => {
  assert.ok(isPublicRepo("git@github.com:WebHare/hooivork.git"));
  assert.ok(isPublicRepo("https://github.com/WebHare/hooivork.git"));
  assert.ok(isPublicRepo("https://github.com/webhare/hooivork"));
  assert.ok(isPublicRepo("ssh://git@github.com/WebHare/hooivork.git"));
  assert.ok(!isPublicRepo("git@github.com:someone/hooivork.git"));
  assert.ok(!isPublicRepo("https://gitlab.example.com/WebHare/hooivork.git"));
  assert.ok(!isPublicRepo("https://github.com/WebHare/hooivork-fork.git"));
  assert.ok(!isPublicRepo(""));
});

test("only the root of a checkout counts as one", async () => {
  const { clone } = setup("root");
  const sub = path.join(clone, "sub");
  mkdirSync(sub);
  assert.equal(await findCheckout(clone), clone);
  assert.equal(await findCheckout(sub), null); //eg. an npm package inside another repository
  const plain = path.join(root, "plain");
  mkdirSync(plain);
  assert.equal(await findCheckout(plain), null);
});

test("the state: up-to-date, dirty, unmerged, updates available", async () => {
  const { work, clone } = setup("states");
  let status = await checkStatus(clone);
  assert.equal(status.state, "uptodate");
  assert.equal(status.main, "origin/main");
  assert.equal(status.branch, "main");

  writeFileSync(path.join(clone, "new.txt"), "x");
  status = await checkStatus(clone);
  assert.equal(status.state, "dirty");
  assert.deepEqual(status.changed, ["?? new.txt"]);

  git(clone, "add", "new.txt");
  git(clone, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "local work");
  status = await checkStatus(clone);
  assert.equal(status.state, "unmerged");
  assert.equal(status.unmergedCount, 1);
  assert.equal(status.unmerged[0].subject, "local work");

  //A new commit on the remote's main wins over everything else, also on a branch of its own
  commit(work, "b.txt", "upstream work");
  git(work, "push", "-q", "origin", "main");
  git(clone, "fetch", "-q");
  git(clone, "checkout", "-q", "-b", "feature");
  writeFileSync(path.join(clone, "a.txt"), "changed");
  status = await checkStatus(clone);
  assert.equal(status.state, "updates");
  assert.equal(status.branch, "feature");
  assert.equal(status.behindCount, 1);
  assert.equal(status.behind[0].subject, "upstream work");
  assert.equal(status.changedCount, 1);
});

test("merge commits of what the checkout already has aren't updates", async () => {
  const { work, clone } = setup("merged");
  commit(clone, "new.txt", "local work");
  assert.equal((await checkStatus(clone)).state, "unmerged");

  //The remote merges the checkout's commit with a merge commit, as a pull request on GitHub does
  git(work, "fetch", "-q", clone, "main:incoming");
  git(work, "merge", "-q", "--no-ff", "-m", "Merge pull request", "incoming");
  git(work, "push", "-q", "origin", "main");
  git(clone, "fetch", "-q");
  let status = await checkStatus(clone);
  assert.equal(status.state, "uptodate");
  assert.equal(status.behindCount, 0);
  assert.deepEqual(status.behind, []);
  assert.equal(status.unmergedCount, 0);

  //Also with newer commits of its own on top
  commit(clone, "newer.txt", "more local work");
  status = await checkStatus(clone);
  assert.equal(status.state, "unmerged");
  assert.equal(status.unmergedCount, 1);

  //A merge commit that brings someone else's work is an update
  git(work, "checkout", "-q", "-b", "other");
  commit(work, "other.txt", "other work");
  git(work, "checkout", "-q", "main");
  git(work, "merge", "-q", "--no-ff", "-m", "Merge other", "other");
  git(work, "push", "-q", "origin", "main");
  git(clone, "fetch", "-q");
  status = await checkStatus(clone);
  assert.equal(status.state, "updates");
  assert.equal(status.behindCount, 3);
});

test("the monitor fetches the main branch and reports changes", async () => {
  const { work, bare, clone } = setup("monitor");
  const fetched: string[] = [];
  const monitor = new UpdateMonitor({
    dir: clone,
    fetchUrlFor: origin => {
      fetched.push(origin);
      return bare;
    },
    checkIntervalMs: 60_000
  });
  after(() => monitor.stop());
  const changes: string[] = [];
  monitor.on("changed", status => changes.push(status.state));

  let status = await monitor.refresh();
  assert.equal(status?.state, "uptodate");
  assert.equal(status?.fetchUrl, bare);
  assert.ok(status?.fetched);
  assert.equal(fetched[0], bare); //the clone's origin

  //It isn't fetched again within the fetch interval, unless asked for after a minute
  commit(work, "b.txt", "upstream work");
  git(work, "push", "-q", "origin", "main");
  status = await monitor.refresh({ fetch: true });
  assert.equal(status?.state, "uptodate");
  assert.deepEqual(changes, ["uptodate"]); //nothing changed, so nothing is reported

  const eager = new UpdateMonitor({ dir: clone, fetchUrlFor: () => bare, fetchIntervalMs: 0 });
  after(() => eager.stop());
  status = await eager.refresh();
  assert.equal(status?.state, "updates");
  assert.equal(status?.behind[0].subject, "upstream work");
});

test("a failing fetch is reported, and the state is still determined", async () => {
  const { clone } = setup("failing");
  const monitor = new UpdateMonitor({ dir: clone, fetchUrlFor: () => path.join(root, "missing.git") });
  after(() => monitor.stop());
  const status = await monitor.refresh();
  assert.equal(status?.state, "uptodate");
  assert.ok(status?.fetchError);
  assert.equal(status?.fetched, "");
});

test("no status when not running from a checkout", async () => {
  const plain = path.join(root, "notacheckout");
  mkdirSync(plain);
  const monitor = new UpdateMonitor({ dir: plain });
  after(() => monitor.stop());
  assert.equal(await monitor.refresh(), null);
  assert.equal(monitor.current, null);
});
