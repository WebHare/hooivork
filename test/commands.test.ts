/* Tests for Hooivork's own slash commands: src/hooivork.yaml, its entrypoints, how a message is matched to a command,
   and the list the message box completes from (shared/commands.ts, server/commands.ts) */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { filterSlashCommands, getCommandQuery, matchCommand, parseEntrypoint, parseHooivorkConfig, type SlashCommandInfo } from "../src/shared/commands.ts";
import { findCommand, getHooivorkConfig, loadEntrypoint } from "../src/server/commands.ts";

test("hooivork.yaml is valid, and each entrypoint exports its function", async () => {
  const { commands, hidden } = getHooivorkConfig().slashCommands;
  assert.deepEqual(commands.map(command => command.name), ["restart", "blocked", "resume-after-summary", "mcp"]);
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

test("The menu offers what matches the typed name, Hooivork's own first", () => {
  assert.equal(getCommandQuery("/"), "");
  assert.equal(getCommandQuery("/res"), "res");
  assert.equal(getCommandQuery("/blocked "), null);
  assert.equal(getCommandQuery("hi /res"), null);
  assert.equal(getCommandQuery(" /res"), null);
  const row = (name: string, source: SlashCommandInfo["source"], more: Partial<SlashCommandInfo> = {}): SlashCommandInfo => ({ name, description: name, argumentHint: "", aliases: [], source, ...more });
  const commands = [
    row("review", "skill"),
    row("usage", "claude", { aliases: ["cost", "stats"] }),
    row("resume-after-summary", "hooivork", { startedConversationOnly: true }),
    row("restart", "hooivork"),
    row("whbv:pr-review", "skill", { aliases: ["pr-review"] }),
    row("context", "claude")
  ];
  const names = (query: string, started = true) => filterSlashCommands(commands, query, started).map(command => command.name);
  assert.deepEqual(names("re"), ["restart", "resume-after-summary", "review", "whbv:pr-review"]);
  assert.deepEqual(names("re", false), ["restart", "review", "whbv:pr-review"], "not for a new conversation");
  assert.deepEqual(names("cos"), ["usage"], "by alias");
  assert.deepEqual(names("pr"), ["whbv:pr-review"]);
  assert.deepEqual(names("tex"), ["context"], "anywhere in the name");
  assert.equal(names("").length, 6);
});

test("Claude Code's commands: without hidden ones and Hooivork's own, once per name, remembered per folder", async () => {
  const { SlashCommandSource } = await import("../src/server/slashcommands.ts");
  const asked: Array<{ cwd?: string; additionalDirectories?: string[] }> = [];
  const reported = [
    { name: "compact", description: "Free up context\n by summarizing", argumentHint: "<instructions>", builtin: true },
    { name: "heapdump", description: "Dump the heap", argumentHint: "", builtin: true },
    { name: "restart", description: "Claude Code's own restart", argumentHint: "", builtin: true },
    { name: "review", description: "A project skill named review", argumentHint: "" },
    { name: "review", description: "Claude Code's review", argumentHint: "", builtin: true, aliases: ["code-review", "color"] },
    { name: "whbv:pr-review", description: "(whbv) Review a PR", argumentHint: "[PR]", aliases: ["pr-review"] }
  ];
  const query = (({ options }: { options: { cwd?: string; additionalDirectories?: string[]; abortController?: AbortController } }) => {
    asked.push({ cwd: options.cwd, additionalDirectories: options.additionalDirectories });
    return Object.assign((async function* () { })(), { supportedCommands: async () => reported });
  }) as unknown as ConstructorParameters<typeof SlashCommandSource>[0];
  const source = new SlashCommandSource(query);
  const commands = await source.get("/work", ["/other"]);
  assert.deepEqual(commands.map(command => [command.name, command.source, command.aliases]), [
    ["compact", "claude", []],
    ["review", "claude", ["code-review"]],
    ["whbv:pr-review", "skill", ["pr-review"]]
  ]);
  assert.equal(commands[0].description, "Free up context\n by summarizing".replace(/\s+/g, " "));
  assert.equal(commands[0].argumentHint, "<instructions>");
  await source.get("/work", ["/other"]);
  assert.equal(asked.length, 1, "remembered");
  await source.get("/elsewhere", []);
  assert.deepEqual(asked, [{ cwd: "/work", additionalDirectories: ["/other"] }, { cwd: "/elsewhere", additionalDirectories: [] }]);

  const failing = new SlashCommandSource((() => (async function* () { })()) as unknown as ConstructorParameters<typeof SlashCommandSource>[0]);
  await assert.rejects(failing.get("/work", []), /can't list the commands/);
});
