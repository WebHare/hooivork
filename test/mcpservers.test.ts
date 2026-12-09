/* Tests for the /mcp command's list of MCP servers (getMcpServers in api.ts, McpToolSource in mcptools.ts): asked
   from the conversation's running Claude Code, or from one started in the conversation's folders */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import type { McpServerStatus, Options } from "@anthropic-ai/claude-agent-sdk";
import { backgroundTasks, fakeClaude, init, resultMessage, sessionState } from "./fakeclaude.ts";
import { until } from "./helpers.ts";
import type { QueryFunction } from "../src/server/conversations.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { ConversationRunner } = await import("../src/server/conversations.ts");
const { createAPI } = await import("../src/server/api.ts");
const { McpToolSource, toServerTools } = await import("../src/server/mcptools.ts");

const folderServers: McpServerStatus[] = [
  { name: "GitLab", status: "connected", scope: "user", config: { type: "http", url: "https://gitlab.example.com/mcp" }, tools: [{ name: "get_job", annotations: { readOnly: true } }] },
  { name: "portal", status: "needs-auth", source: "project", config: { type: "http", url: "https://portal.example.com/mcp" } }
];

/** A fake Claude Code started to list the MCP servers in a folder: records what it was started with */
function fakeStatusQuery() {
  const started: Options[] = [];
  const query = (({ options }: Parameters<QueryFunction>[0]) => {
    started.push(options);
    return { mcpServerStatus: async () => folderServers };
  }) as unknown as QueryFunction;
  return { query, started };
}

test("/mcp lists the servers of the running Claude Code, otherwise those of one started in the conversation's folders", async () => {
  const work = path.join(home, "work");
  const other = path.join(home, "other");
  mkdirSync(work);
  mkdirSync(other);
  let release = () => { };
  const done = new Promise<void>(resolve => release = resolve);
  const claude = fakeClaude(async function* (turn) {
    yield init(`fake-session-${Math.random()}`, work);
    if (turn.prompt === "Wait") { //keeps Claude Code running for a background task
      yield backgroundTasks("sleep");
      yield resultMessage(false, "Waiting");
      yield sessionState("idle");
      await done;
      yield backgroundTasks();
      return;
    }
    yield resultMessage(false, "Done");
  });
  claude.controls.mcpServers = [
    { name: "hooivork", status: "connected", source: "sdk", tools: [{ name: "add_todo" }] },
    { name: "GitLab", status: "pending" }
  ];
  const runner = new ConversationRunner({ query: claude.query, stopGraceMs: 50, continueGraceMs: 10 });
  const status = fakeStatusQuery();
  const api = createAPI({ conversations: runner, terminals: {} as never, mcpTools: new McpToolSource(status.query, { pollMs: 1 }) });
  const workspaceId = await api.addWorkspace({ title: "Test", folders: [{ type: "folder", value: work }, { type: "folder", value: other }] });

  const waiting = await api.startConversation({ workspaceId, prompt: "Wait" });
  await until(runner, waiting, live => !live.running && live.background.length > 0, "the turn to end with a background task");
  //Pending servers are asked again until they have connected
  setTimeout(() => claude.controls.mcpServers = [...claude.controls.mcpServers.slice(0, 1), { name: "GitLab", status: "connected", tools: [] }], 20);
  const live = await api.getMcpServers({ workspaceId, convId: waiting });
  assert.equal(live.live, true);
  assert.deepEqual(live.servers.map(s => [s.name, s.status]), [["GitLab", "connected"]], "without Hooivork's own in-process server");
  assert.equal(status.started.length, 0, "no Claude Code started for it");

  const ended = await api.startConversation({ workspaceId, prompt: "Go" });
  await until(runner, ended, l => !l.running, "the end of the turn");
  const fresh = await api.getMcpServers({ workspaceId, convId: ended });
  assert.equal(fresh.live, false);
  assert.equal(fresh.folder, work);
  assert.deepEqual(fresh.servers.map(s => [s.name, s.status, s.scope]), [["GitLab", "connected", "user"], ["portal", "needs-auth", "project"]]);
  assert.equal(status.started[0].cwd, work, "in the conversation's folder");
  assert.deepEqual(status.started[0].additionalDirectories, [other], "with the workspace's other folders");
  assert.equal(status.started[0].settingSources, undefined, "with the settings a conversation loads");

  await api.getMcpServers({ workspaceId, convId: ended });
  assert.equal(status.started.length, 1, "remembered");
  await api.getMcpServers({ workspaceId, convId: ended, refresh: true });
  assert.equal(status.started.length, 2, "asked again on refresh");

  //A new conversation: the folders it would start in
  const newOne = await api.getMcpServers({ workspaceId });
  assert.equal(newOne.live, false);
  assert.equal(newOne.folder, work);

  //Let the waiting conversation end, before its data folder is removed
  release();
  await until(runner, waiting, l => !l.running && !l.background.length, "the end of the background task");
  await new Promise(resolve => setTimeout(resolve, 50));
});

test("A server's scope, transport and address are listed", () => {
  const [gitlab, portal] = toServerTools(folderServers);
  assert.deepEqual({ ...gitlab, tools: undefined }, { name: "GitLab", status: "connected", scope: "user", transport: "http", url: "https://gitlab.example.com/mcp", tools: undefined });
  assert.equal(portal.scope, "project", "the source, which says where it came from");
  assert.deepEqual(toServerTools([{ name: "claude.ai Gmail", status: "connected", scope: "claudeai", config: { type: "claudeai-proxy", url: "https://proxy", id: "x" } }])[0].url, undefined, "not the proxy's address");
});
