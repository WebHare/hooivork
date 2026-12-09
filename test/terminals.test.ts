/* Tests for the status of terminals, with real bash shells (through node-pty, as in the app): commands running and
   ending, the bell, unread, and how terminals count in the workspace's status. They run against a temporary data folder
   and working folder. The shells load your own bash startup files, as they do in the app */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { fakeClaude } from "./fakeclaude.ts";
import { eventually, FakeViewers } from "./helpers.ts";
import type { Attention } from "../src/server/attention.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded

const { ConversationRunner } = await import("../src/server/conversations.ts");
const { TerminalRunner } = await import("../src/server/terminals.ts");
const { createAPI } = await import("../src/server/api.ts");
const { trackUnread } = await import("../src/server/unread.ts");

const terminals = new TerminalRunner;
const conversations = new ConversationRunner({ query: fakeClaude(async function* () {}).query });
/** One for all tests: unread tracking listens to the runners, which the tests share */
const viewers = new FakeViewers;
trackUnread([conversations, terminals], viewers);
after(() => {
  terminals.close();
  //The shells exit (and pending meta.json writes land) while we remove the folder, so retry on ENOTEMPTY
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** Shells take a moment to start (they load the user's startup files) */
const shellTimeout = 10_000;

async function setup() {
  const api = createAPI({ conversations, terminals });
  const work = path.join(home, `work-${Math.random().toString(36).slice(2)}`);
  mkdirSync(work);
  const workspaceId = await api.addWorkspace({ title: "Shells", folders: [{ type: "folder", value: work }] });
  const convId = await api.startTerminal({ workspaceId });
  const row = async () => (await api.listConversations({ workspaceId })).find(c => c.id === convId)!;
  const workspace = async () => (await api.listWorkspaces()).find(t => t.id === workspaceId)!;
  /** Wait until the terminal's status (and label) is as expected */
  const expect = (status: string, label?: string | RegExp, timeoutMs = shellTimeout) => eventually(async () => {
    const r = await row();
    assert.equal(r.status, status, `status: ${r.statusLabel}`);
    if (typeof label === "string")
      assert.equal(r.statusLabel, label);
    else if (label)
      assert.match(r.statusLabel, label);
  }, timeoutMs);
  const type = (text: string) => terminals.write({ workspaceId, convId }, text);
  return { api, viewers, workspaceId, convId, row, workspace, expect, type };
}

test("A terminal shows whether a command runs and how it ended", { timeout: 30_000 }, async () => {
  const { viewers, convId, row, workspace, expect, type } = await setup();
  await expect("shell", "Ready");
  viewers.look(convId); //you're looking at it while you type

  type("sleep 0.5; false\r");
  await expect("working", "Running: sleep 0.5; false");
  assert.equal((await workspace()).status, "working");
  assert.equal((await workspace()).statusLabel, "Working");

  await expect("error", "Failed (exit 1)");
  assert.equal((await row()).unread, false, "you were looking");
  assert.equal((await workspace()).status, "error");

  type("true\r");
  await expect("shell", "Ready");
  assert.equal((await workspace()).status, "shell");
  assert.equal((await workspace()).statusLabel, "Ready");
});

test("A command that ends while nobody looks makes the terminal unread", { timeout: 30_000 }, async () => {
  const { viewers, convId, row, workspace, expect, type } = await setup();
  await expect("shell");
  type("sleep 0.5\r");
  await expect("working");
  //you walked away
  await expect("shell", "Ready");
  await eventually(async () => assert.equal((await row()).unread, true));
  assert.equal((await workspace()).status, "unread");

  viewers.look(convId);
  await eventually(async () => assert.equal((await row()).unread, false));
  assert.equal((await workspace()).status, "shell");
});

test("The bell while a command runs needs your input, until you type", { timeout: 30_000 }, async () => {
  const { viewers, convId, workspace, expect, type } = await setup();
  await expect("shell");
  viewers.look(convId);
  type("printf 'Continue? '; sleep 0.2; printf '\\a'; read answer\r");
  await expect("input", "Needs your input");
  assert.equal((await workspace()).status, "input");

  terminals.write({ workspaceId: (await workspace()).id, convId }, "\x1b[I"); //focus in: sent by the terminal, not you
  await new Promise(resolve => setTimeout(resolve, 100));
  await expect("input", undefined, 0);

  type("y");
  await expect("working");
  type("\r");
  await expect("shell", "Ready");
});

test("A shell that exits by itself makes the terminal unread, stopping it doesn't", { timeout: 30_000 }, async () => {
  const first = await setup();
  await first.expect("shell");
  first.type("exit\r");
  await first.expect("ended", "Shell ended");
  await eventually(async () => assert.equal((await first.row()).unread, true));

  const second = await setup();
  await second.expect("shell");
  await second.api.stopConversation({ workspaceId: second.workspaceId, convId: second.convId });
  await second.expect("ended");
  await new Promise(resolve => setTimeout(resolve, 100)); //give a wrong unread update the time to happen
  assert.equal((await second.row()).unread, false);
});

test("A terminal's states count in its workspace's status", { timeout: 30_000 }, async () => {
  const { api, viewers, workspaceId, convId, workspace, expect, type } = await setup();
  await expect("shell");
  viewers.look(convId);
  assert.equal((await workspace()).status, "shell");

  type("sleep 30\r");
  await expect("working");
  assert.equal((await workspace()).status, "working");
  type("\x03"); //Ctrl-C
  await expect("error", "Failed (exit 130)");
  assert.equal((await workspace()).status, "error");

  await api.stopConversation({ workspaceId, convId });
  await expect("ended");
  assert.equal((await workspace()).status, "ended");
  assert.equal((await workspace()).statusLabel, "Shell ended");
});

test("A terminal tells when a program wants attention, a command ends and the shell exits", { timeout: 30_000 }, async () => {
  const { convId, expect, type } = await setup();
  const events: Attention[] = [];
  const listener = (_workspaceId: string, id: string, attention: Attention) => id === convId && events.push(attention);
  terminals.on("attention", listener);
  try {
    await expect("shell");
    type("printf '\\a'; sleep 0.2; false\r");
    await expect("error");
    type("echo hi\r");
    await eventually(async () => assert.equal(events.length, 3));
    type("exit 3\r");
    await expect("ended");
    await eventually(async () => assert.equal(events.length, 4));
    assert.deepEqual(events, [
      { kind: "input", text: "Needs your input: printf '\\a'; sleep 0.2; false" },
      { kind: "error", text: "Failed (exit 1): printf '\\a'; sleep 0.2; false" },
      { kind: "done", text: "Finished: echo hi" },
      { kind: "ended", text: "The shell exited with code 3" }
    ]);
  } finally {
    terminals.off("attention", listener);
  }
});

test("A terminal moves to another workspace with its folder, only while its shell doesn't run", { timeout: 30_000 }, async () => {
  const { getTerminalDir } = await import("../src/server/config.ts");
  const { api, workspaceId, convId, row, expect } = await setup();
  await expect("shell");
  const target = await api.addWorkspace({ title: "Other shells", folders: [{ type: "folder", value: home }] });
  assert.equal((await row()).canMove, false);
  await assert.rejects(api.moveConversation({ workspaceId, convId, targetWorkspaceId: target }), /stop it first/);

  await api.stopConversation({ workspaceId, convId });
  await expect("ended");
  assert.equal((await row()).canMove, true);
  await api.moveConversation({ workspaceId, convId, targetWorkspaceId: target });
  assert.equal(existsSync(getTerminalDir(workspaceId, convId)), false);
  assert.equal(existsSync(path.join(getTerminalDir(target, convId), "output.log")), true);
  const moved = (await api.listConversations({ workspaceId: target })).find(c => c.id === convId);
  assert.equal(moved?.type, "terminal");
  assert.equal(moved?.status, "ended");
});

test("Only a terminal whose shell has ended can be archived", { timeout: 30_000 }, async () => {
  const { api, workspaceId, convId, row, workspace, expect } = await setup();
  await expect("shell", "Ready");
  assert.equal((await row()).canArchive, false);
  await assert.rejects(api.archiveConversation({ workspaceId, convId }), /Only a terminal whose shell has ended/);

  await api.stopConversation({ workspaceId, convId });
  await expect("ended");
  assert.equal((await row()).canArchive, true);
  await api.archiveConversation({ workspaceId, convId });
  assert.equal((await row()).status, "archived");
  assert.equal((await workspace()).status, "", "an archived terminal doesn't count for the workspace");
  await assert.rejects(api.updateConversation({ workspaceId, convId, name: "Renamed" }), /This terminal is archived/);

  await api.unarchiveConversation({ workspaceId, convId });
  await expect("ended", "Shell ended");
});
