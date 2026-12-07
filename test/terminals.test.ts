/* Tests for the status of terminals, with real bash shells (through node-pty, as in the app): commands running and
   ending, the bell, unread, and how terminals count in the task's status. They run against a temporary data folder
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
  const taskId = await api.addTask({ title: "Shells", folders: [{ type: "folder", value: work }] });
  const convId = await api.startTerminal({ taskId });
  const row = async () => (await api.listConversations({ taskId })).find(c => c.id === convId)!;
  const task = async () => (await api.listTasks()).find(t => t.id === taskId)!;
  /** Wait until the terminal's status (and label) is as expected */
  const expect = (status: string, label?: string | RegExp, timeoutMs = shellTimeout) => eventually(async () => {
    const r = await row();
    assert.equal(r.status, status, `status: ${r.statusLabel}`);
    if (typeof label === "string")
      assert.equal(r.statusLabel, label);
    else if (label)
      assert.match(r.statusLabel, label);
  }, timeoutMs);
  const type = (text: string) => terminals.write({ taskId, convId }, text);
  return { api, viewers, taskId, convId, row, task, expect, type };
}

test("A terminal shows whether a command runs and how it ended", { timeout: 30_000 }, async () => {
  const { viewers, convId, row, task, expect, type } = await setup();
  await expect("shell", "Ready");
  viewers.look(convId); //you're looking at it while you type

  type("sleep 0.5; false\r");
  await expect("working", "Running: sleep 0.5; false");
  assert.equal((await task()).status, "working");
  assert.equal((await task()).statusLabel, "Working");

  await expect("error", "Failed (exit 1)");
  assert.equal((await row()).unread, false, "you were looking");
  assert.equal((await task()).status, "error");

  type("true\r");
  await expect("shell", "Ready");
  assert.equal((await task()).status, "shell");
  assert.equal((await task()).statusLabel, "Ready");
});

test("A command that ends while nobody looks makes the terminal unread", { timeout: 30_000 }, async () => {
  const { viewers, convId, row, task, expect, type } = await setup();
  await expect("shell");
  type("sleep 0.5\r");
  await expect("working");
  //you walked away
  await expect("shell", "Ready");
  await eventually(async () => assert.equal((await row()).unread, true));
  assert.equal((await task()).status, "unread");

  viewers.look(convId);
  await eventually(async () => assert.equal((await row()).unread, false));
  assert.equal((await task()).status, "shell");
});

test("The bell while a command runs needs your input, until you type", { timeout: 30_000 }, async () => {
  const { viewers, convId, task, expect, type } = await setup();
  await expect("shell");
  viewers.look(convId);
  type("printf 'Continue? '; sleep 0.2; printf '\\a'; read answer\r");
  await expect("input", "Needs your input");
  assert.equal((await task()).status, "input");

  terminals.write({ taskId: (await task()).id, convId }, "\x1b[I"); //focus in: sent by the terminal, not you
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
  await second.api.stopConversation({ taskId: second.taskId, convId: second.convId });
  await second.expect("ended");
  await new Promise(resolve => setTimeout(resolve, 100)); //give a wrong unread update the time to happen
  assert.equal((await second.row()).unread, false);
});

test("A terminal's states count in its task's status", { timeout: 30_000 }, async () => {
  const { api, viewers, taskId, convId, task, expect, type } = await setup();
  await expect("shell");
  viewers.look(convId);
  assert.equal((await task()).status, "shell");

  type("sleep 30\r");
  await expect("working");
  assert.equal((await task()).status, "working");
  type("\x03"); //Ctrl-C
  await expect("error", "Failed (exit 130)");
  assert.equal((await task()).status, "error");

  await api.stopConversation({ taskId, convId });
  await expect("ended");
  assert.equal((await task()).status, "ended");
  assert.equal((await task()).statusLabel, "Shell ended");
});

test("A terminal tells when a program wants attention, a command ends and the shell exits", { timeout: 30_000 }, async () => {
  const { convId, expect, type } = await setup();
  const events: Attention[] = [];
  const listener = (_taskId: string, id: string, attention: Attention) => id === convId && events.push(attention);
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
  const { api, taskId, convId, row, expect } = await setup();
  await expect("shell");
  const target = await api.addTask({ title: "Other shells", folders: [{ type: "folder", value: home }] });
  assert.equal((await row()).canMove, false);
  await assert.rejects(api.moveConversation({ taskId, convId, targetTaskId: target }), /stop it first/);

  await api.stopConversation({ taskId, convId });
  await expect("ended");
  assert.equal((await row()).canMove, true);
  await api.moveConversation({ taskId, convId, targetTaskId: target });
  assert.equal(existsSync(getTerminalDir(taskId, convId)), false);
  assert.equal(existsSync(path.join(getTerminalDir(target, convId), "output.log")), true);
  const moved = (await api.listConversations({ taskId: target })).find(c => c.id === convId);
  assert.equal(moved?.type, "terminal");
  assert.equal(moved?.status, "ended");
});

test("Only a terminal whose shell has ended can be archived", { timeout: 30_000 }, async () => {
  const { api, taskId, convId, row, task, expect } = await setup();
  await expect("shell", "Ready");
  assert.equal((await row()).canArchive, false);
  await assert.rejects(api.archiveConversation({ taskId, convId }), /Only a terminal whose shell has ended/);

  await api.stopConversation({ taskId, convId });
  await expect("ended");
  assert.equal((await row()).canArchive, true);
  await api.archiveConversation({ taskId, convId });
  assert.equal((await row()).status, "archived");
  assert.equal((await task()).status, "", "an archived terminal doesn't count for the task");
  await assert.rejects(api.updateConversation({ taskId, convId, name: "Renamed" }), /This terminal is archived/);

  await api.unarchiveConversation({ taskId, convId });
  await expect("ended", "Shell ended");
});
