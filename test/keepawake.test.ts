/* Tests for keeping the computer awake while devices are paired (server/keepawake.ts) */

import assert from "node:assert/strict";
import { test } from "node:test";
import { getKeepAwakeCommand, KeepAwake, wantsKeepAwake } from "../src/server/keepawake.ts";
import { eventually } from "./helpers.ts";

test("only with the setting on and a paired device", () => {
  assert.equal(wantsKeepAwake({ keepAwake: true }, 1), true);
  assert.equal(wantsKeepAwake({ keepAwake: true }, 0), false);
  assert.equal(wantsKeepAwake({ keepAwake: false }, 3), false);
});

test("the command ends with the backend, and there is none on other systems", () => {
  assert.deepEqual(getKeepAwakeCommand("darwin", 123), ["caffeinate", "-i", "-w", "123"]);
  assert.deepEqual(getKeepAwakeCommand("linux", 123)?.slice(-4), ["tail", "--pid=123", "-f", "/dev/null"]);
  assert.equal(getKeepAwakeCommand("win32", 123), null);
  assert.deepEqual(new KeepAwake(null).getStatus(), { supported: false, active: false, error: "" });
});

test("the command runs while the computer must stay awake", async () => {
  const keepAwake = new KeepAwake([process.execPath, "-e", "setInterval(() => {}, 1000)"]);
  assert.deepEqual(keepAwake.getStatus(), { supported: true, active: false, error: "" });
  keepAwake.set(true);
  keepAwake.set(true); //once
  assert.equal(keepAwake.getStatus().active, true);
  keepAwake.set(false);
  assert.equal(keepAwake.getStatus().active, false);
  keepAwake.set(true);
  assert.equal(keepAwake.getStatus().active, true);
  keepAwake.close();
  assert.equal(keepAwake.getStatus().active, false);
});

test("a command that can't start is reported", async () => {
  const keepAwake = new KeepAwake(["/nonexistent/keep-awake"]);
  keepAwake.set(true);
  await eventually(async () => assert.match(keepAwake.getStatus().error, /ENOENT/));
  assert.equal(keepAwake.getStatus().active, false);
});
