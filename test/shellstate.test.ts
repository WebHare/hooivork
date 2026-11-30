/* Tests for following a shell's state from its output (shellstate.ts) */

import assert from "node:assert/strict";
import { test } from "node:test";
import { ShellTracker } from "../src/server/shellstate.ts";
import { isAutomaticReply } from "../src/server/terminals.ts";

const osc = (body: string) => `\x1b]${body}\x07`;
const prompt = osc("133;A") + "$ " + osc("133;B");

test("A command runs from 133;C until 133;D, with its command line and exit code", () => {
  const tracker = new ShellTracker;
  assert.deepEqual(tracker.feed(prompt), { started: false, ended: false, attention: false });
  assert.equal(tracker.state.running, false);

  assert.deepEqual(tracker.feed(osc("633;E;npm test \\x3b echo a\\\\b\\x0anext") + osc("133;C") + "output\r\n"), { started: true, ended: false, attention: false });
  assert.deepEqual(tracker.state, { command: "npm test ; echo a\\b\nnext", running: true, exitCode: null, attention: false });

  assert.deepEqual(tracker.feed(osc("133;D;2") + prompt), { started: false, ended: true, attention: false });
  assert.deepEqual(tracker.state, { command: "npm test ; echo a\\b\nnext", running: false, exitCode: 2, attention: false });
});

test("Escape sequences split over chunks are followed", () => {
  const tracker = new ShellTracker;
  const output = osc("633;E;make") + osc("133;C") + "building\x1b[1mbold\x1b[0m" + osc("133;D;0");
  const events = [];
  for (const char of output) //one character at a time
    events.push(tracker.feed(char));
  assert.equal(events.filter(e => e.started).length, 1);
  assert.equal(events.filter(e => e.ended).length, 1);
  assert.deepEqual(tracker.state, { command: "make", running: false, exitCode: 0, attention: false });
});

test("OSC with the ST terminator works too", () => {
  const tracker = new ShellTracker;
  tracker.feed("\x1b]133;C\x1b\\");
  assert.equal(tracker.state.running, true);
});

test("The bell and notifications want attention, but only while a command runs", () => {
  const tracker = new ShellTracker;
  assert.equal(tracker.feed("\x07").attention, false, "bash rings the bell at the prompt, eg. for tab completion");
  assert.equal(tracker.state.attention, false);

  tracker.feed(osc("133;C"));
  assert.equal(tracker.feed("Password:\x07").attention, true);
  assert.equal(tracker.feed("\x07").attention, false, "only reported once");
  assert.equal(tracker.clearAttention(), true);
  assert.equal(tracker.state.attention, false);

  assert.equal(tracker.feed(osc("9;Claude needs your permission")).attention, true, "OSC 9 notification");
  tracker.clearAttention();
  assert.equal(tracker.feed(osc("777;notify;Claude;Waiting for input")).attention, true, "OSC 777 notification");
  tracker.clearAttention();
  assert.equal(tracker.feed(osc("9;4;1;50")).attention, false, "OSC 9;4 is a progress bar");
  assert.equal(tracker.feed(osc("7;file://host/tmp")).attention, false, "the BEL ending an OSC isn't a bell");

  tracker.feed("\x07");
  tracker.feed(osc("133;D;0"));
  assert.equal(tracker.state.attention, false, "the command ending clears it");
});

test("133;D without a running command is ignored", () => {
  const tracker = new ShellTracker;
  assert.equal(tracker.feed(osc("133;D;1")).ended, false);
  assert.equal(tracker.state.exitCode, null);
});

test("Automatic replies of the terminal aren't input from the user", () => {
  assert.equal(isAutomaticReply("\x1b[I"), true, "focus in");
  assert.equal(isAutomaticReply("\x1b[O"), true, "focus out");
  assert.equal(isAutomaticReply("\x1b[12;40R"), true, "cursor position");
  assert.equal(isAutomaticReply("\x1b[?1;2c"), true, "device attributes");
  assert.equal(isAutomaticReply("\x1b]11;rgb:ffff/ffff/ffff\x07"), true, "background color");
  assert.equal(isAutomaticReply("y"), false);
  assert.equal(isAutomaticReply("\r"), false);
  assert.equal(isAutomaticReply("\x1b"), false, "the Esc key");
  assert.equal(isAutomaticReply("\x1b[A"), false, "arrow up");
  assert.equal(isAutomaticReply("\x1b[Iy"), false);
});
