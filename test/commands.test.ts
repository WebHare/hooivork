/* Tests for Hooivork's own slash commands: src/hooivork.yaml, its entrypoints and how a message is matched to a
   command (shared/commands.ts, server/commands.ts) */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { matchCommand, parseEntrypoint, parseHooivorkConfig } from "../src/shared/commands.ts";
import { findCommand, getHooivorkConfig, loadEntrypoint } from "../src/server/commands.ts";

test("hooivork.yaml is valid, and each entrypoint exports its function", async () => {
  const { commands, hidden } = getHooivorkConfig().slashCommands;
  assert.deepEqual(commands.map(command => command.name), ["restart", "blocked", "resume-after-summary"]);
  assert.ok(hidden.includes("heapdump"));
  for (const command of commands) {
    const entrypoint = parseEntrypoint(command.entrypoint);
    if (entrypoint.side === "server") {
      assert.equal(typeof await loadEntrypoint(command.entrypoint), "function", command.entrypoint);
    } else {
      //Browser code can't be imported here: Vite checks the import when it builds (vite.commands.ts). Look for the export
      const source = readFileSync(new URL(`../src/${entrypoint.file}`, import.meta.url), "utf8");
      assert.match(source, new RegExp(`^export (?:const|(?:async )?function) ${entrypoint.exportName}\\b`, "m"), command.entrypoint);
    }
  }
});

test("Entrypoints are checked", () => {
  assert.deepEqual(parseEntrypoint("server/blockers.ts#blockedCommand"), { side: "server", file: "server/blockers.ts", exportName: "blockedCommand" });
  assert.deepEqual(parseEntrypoint("client/restart.ts#restartCommand").side, "client");
  assert.deepEqual(parseEntrypoint("plugins/webhare/index.ts#run").side, "server");
  for (const wrong of ["server/blockers.ts", "server/../../etc/x.ts#run", "/etc/x.ts#run", "shared/commands.ts#run", "server/x.js#run", "server/x.ts#not-a-name"])
    assert.throws(() => parseEntrypoint(wrong), /not an entrypoint/, wrong);
});

test("hooivork.yaml is validated", () => {
  const valid = { name: "x", description: "Does x", entrypoint: "server/x.ts#x" };
  const config = (commands: unknown[], hidden: unknown[] = []) => ({ slashCommands: { commands, hidden } });
  assert.deepEqual(parseHooivorkConfig(config([valid], ["color"])).slashCommands, { commands: [valid], hidden: ["color"] });
  assert.throws(() => parseHooivorkConfig({}), /slashCommands/);
  assert.throws(() => parseHooivorkConfig(config([{ ...valid, name: "/x" }])), /needs a name/);
  assert.throws(() => parseHooivorkConfig(config([valid, valid])), /listed twice/);
  assert.throws(() => parseHooivorkConfig(config([{ ...valid, description: "" }])), /needs a description/);
  assert.throws(() => parseHooivorkConfig(config([{ ...valid, entrypoint: "x.ts" }])), /command x: "x.ts" is not an entrypoint/);
  assert.throws(() => parseHooivorkConfig(config([{ ...valid, startedConversationOnly: "yes" }])), /true or false/);
  assert.throws(() => parseHooivorkConfig(config([valid], [""])), /hidden command/);
});

test("A message is a command only as /<name>, with arguments only if it takes them", async () => {
  const commands = [{ name: "restart" }, { name: "blocked", argumentHint: "<what>" }];
  assert.deepEqual(matchCommand(commands, " /restart \n"), { command: commands[0], args: "" });
  assert.equal(matchCommand(commands, "/restart now"), null, "no arguments: goes to Claude");
  assert.deepEqual(matchCommand(commands, "  /blocked\nwait for\nthe reply "), { command: commands[1], args: "wait for\nthe reply" });
  assert.deepEqual(matchCommand(commands, "/blocked"), { command: commands[1], args: "" });
  assert.equal(matchCommand(commands, "/blockedfoo"), null);
  assert.equal(matchCommand(commands, "please /blocked"), null);
  assert.equal(matchCommand(commands, "/compact"), null);

  assert.equal((await findCommand("/blocked wait"))?.definition.name, "blocked");
  assert.equal(typeof (await findCommand("/blocked wait"))?.command, "function");
  assert.equal((await findCommand("/restart"))?.command, null, "runs in the browser");
  assert.equal(await findCommand("/resume-after-summary please"), null);
});
