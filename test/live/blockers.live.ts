/* Live tests: checking a blocker with the real Claude (the setting blockerModel, Haiku by default) through the Agent
   SDK (see requests.live.ts for what live tests are). The check looks at a file in a temporary folder */

import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const { updateState, readState, findConversation, newTaskId } = await import("../../src/server/state.ts");

const timeout = 300_000;

test("A check reads a file and finds the blocker still blocked, then resolved", { timeout }, async () => {
  const taskId = newTaskId();
  const convId = "liveblocker";
  await updateState(state => {
    state.tasks.push({
      id: taskId, title: "Live", started: new Date().toISOString(), updated: new Date().toISOString(),
      folders: [{ type: "folder", value: work }],
      conversations: [{ id: convId, sessionId: "", name: "Live", prompt: "", started: new Date().toISOString(), startFolder: work, cwd: work }]
    });
  });
  const status = path.join(work, "deploy-status.txt");
  writeFileSync(status, "deploy: running\n");
  const runner = new BlockerRunner({ query: sdkQuery as QueryFunction });
  after(() => runner.close());
  const blocker = await addBlocker(taskId, convId, {
    summary: "wait for the deploy",
    kind: "check",
    checkPrompt: `Read the file ${status}. The blocker is resolved when it says "deploy: done".`
  }, false);
  const stored = async () => findConversation(await readState(), convId)!.blockers![0];

  await runner.checkNow(taskId, convId, blocker.id);
  await eventually(async () => assert.equal((await stored()).checks, 1), timeout / 2);
  assert.equal((await stored()).lastOutcome, "blocked", (await stored()).lastFinding);
  assert.ok((await stored()).tokens.output > 0, "it counted the tokens");

  writeFileSync(status, "deploy: done\n");
  await runner.checkNow(taskId, convId, blocker.id);
  await eventually(async () => assert.equal((await stored()).checks, 2), timeout / 2);
  assert.equal((await stored()).state, "resolved", (await stored()).lastFinding);
  const checks = await listChecks(taskId, convId, blocker.id);
  assert.deepEqual(checks.map(c => c.outcome), ["resolved", "blocked"]);
});
