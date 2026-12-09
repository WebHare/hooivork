/* Live tests: checking a blocker with the real Claude (the setting blockerModel, Haiku by default) through the Agent
   SDK (see requests.live.ts for what live tests are). The check looks at a file in a temporary folder */

import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import type { QueryFunction } from "../../src/server/conversations.ts";
import { eventually } from "../helpers.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-live-"));
const work = mkdtempSync(path.join(os.tmpdir(), "hooivork-live-work-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
});

const { BlockerRunner, addBlocker, listChecks } = await import("../../src/server/blockers.ts");
const { updateState, readState, findConversation, newWorkspaceId } = await import("../../src/server/state.ts");
const { getBlockerDir } = await import("../../src/server/config.ts");

const timeout = 300_000;

test("A check reads a file and finds the blocker still blocked, then resolved", { timeout }, async () => {
  const workspaceId = newWorkspaceId();
  const convId = "liveblocker";
  await updateState(state => {
    state.workspaces.push({
      id: workspaceId, title: "Live", started: new Date().toISOString(), updated: new Date().toISOString(),
      folders: [{ type: "folder", value: work }],
      conversations: [{ id: convId, sessionId: "", name: "Live", prompt: "", started: new Date().toISOString(), startFolder: work, cwd: work }]
    });
  });
  const status = path.join(work, "deploy-status.txt");
  writeFileSync(status, "deploy: running\n");
  const runner = new BlockerRunner({ query: sdkQuery as QueryFunction });
  after(() => runner.close());
  const blocker = await addBlocker(workspaceId, convId, {
    summary: "wait for the deploy",
    kind: "check",
    checkPrompt: `Read the file ${status}. The blocker is resolved when it says "deploy: done".`
  }, false);
  const stored = async () => findConversation(await readState(), convId)!.blockers![0];

  await runner.checkNow(workspaceId, convId, blocker.id);
  await eventually(async () => assert.equal((await stored()).checks, 1), timeout / 2);
  assert.equal((await stored()).lastOutcome, "blocked", (await stored()).lastFinding);
  assert.ok((await stored()).tokens.output > 0, "it counted the tokens");

  writeFileSync(status, "deploy: done\n");
  await runner.checkNow(workspaceId, convId, blocker.id);
  await eventually(async () => assert.equal((await stored()).checks, 2), timeout / 2);
  assert.equal((await stored()).state, "resolved", (await stored()).lastFinding);
  const checks = await listChecks(workspaceId, convId, blocker.id);
  assert.deepEqual(checks.map(c => c.outcome), ["resolved", "blocked"]);
});

test("A check may run a git command that only reads", { timeout }, async () => {
  const repo = mkdtempSync(path.join(work, "repo-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  git("init", "-q");
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "Release 4.2 is out");
  const workspaceId = newWorkspaceId();
  const convId = "livegitblocker";
  await updateState(state => {
    state.workspaces.push({
      id: workspaceId, title: "Live git", started: new Date().toISOString(), updated: new Date().toISOString(),
      folders: [{ type: "folder", value: repo }],
      conversations: [{ id: convId, sessionId: "", name: "Live git", prompt: "", started: new Date().toISOString(), startFolder: repo, cwd: repo }]
    });
  });
  const runner = new BlockerRunner({ query: sdkQuery as QueryFunction });
  after(() => runner.close());
  const blocker = await addBlocker(workspaceId, convId, {
    summary: "wait for the release",
    kind: "check",
    checkPrompt: `Run: git -C ${repo} log -1 --format=%s. The blocker is resolved when the subject of that commit says a release is out.`
  }, false);
  const stored = async () => findConversation(await readState(), convId)!.blockers![0];

  await runner.checkNow(workspaceId, convId, blocker.id);
  await eventually(async () => assert.equal((await stored()).checks, 1), timeout / 2);
  assert.equal((await stored()).state, "resolved", (await stored()).lastFinding);
  const dir = getBlockerDir(workspaceId, convId, blocker.id);
  const lines = readdirSync(dir).flatMap(file => readFileSync(path.join(dir, file), "utf8").trim().split("\n").map(line => JSON.parse(line)));
  const ranBash = lines.some(m => m.type === "assistant" && m.message?.content?.some((c: { type: string; name?: string }) => c.type === "tool_use" && c.name === "Bash"));
  assert.ok(ranBash, "it ran git through Bash");
  const result = lines.find(m => m.type === "result");
  assert.deepEqual(result.permission_denials.filter((d: { tool_name: string }) => d.tool_name === "Bash"), [], "the git command wasn't denied");
});
