/* Tests for listing the MCP tools for blocker checks (mcptools.ts) and telling Claude about them (tools.ts) */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { McpToolSource, readOnlyToolNames } from "../src/server/mcptools.ts";
import { describeCheckMcpTools } from "../src/server/tools.ts";
import type { QueryFunction } from "../src/server/conversations.ts";

/** A fake query whose MCP servers are pending for the first `pendingAsks` asks */
function fakeQuery(pendingAsks: number) {
  let asks = 0;
  let aborted = false;
  const query = (({ options }: Parameters<QueryFunction>[0]) => {
    options?.abortController?.signal.addEventListener("abort", () => aborted = true);
    return {
      mcpServerStatus: async (): Promise<McpServerStatus[]> => ++asks <= pendingAsks
        ? [{ name: "GitLab", status: "pending" }]
        : [
          { name: "GitLab", status: "connected", tools: [{ name: "save_note", description: "Add a note\nmore", annotations: { destructive: false } }, { name: "get_work_item", annotations: { readOnly: true } }] },
          { name: "Broken", status: "failed", error: "no such command" },
          { name: "claude.ai Gmail", status: "connected", tools: [{ name: "search_threads" }] }
        ]
    };
  }) as unknown as QueryFunction;
  return { query, asks: () => asks, aborted: () => aborted };
}

test("The MCP tools are listed once the servers have connected, and remembered", async () => {
  const fake = fakeQuery(2);
  const source = new McpToolSource(fake.query, { pollMs: 1 });
  const servers = await source.get();
  assert.equal(fake.asks(), 3, "it waited for the pending server");
  assert.ok(fake.aborted(), "Claude Code was stopped");
  assert.deepEqual(servers.map(s => [s.name, s.status]), [["Broken", "failed"], ["claude.ai Gmail", "connected"], ["GitLab", "connected"]]);
  assert.equal(servers[1].tools[0].name, "mcp__claude_ai_Gmail__search_threads", "named as Claude Code names it");
  assert.equal(servers[0].error, "no such command");
  assert.deepEqual(servers[2].tools, [
    { name: "mcp__GitLab__get_work_item", title: "get_work_item", description: "", readOnly: true, destructive: false },
    { name: "mcp__GitLab__save_note", title: "save_note", description: "Add a note", readOnly: false, destructive: false }
  ]);
  await source.get();
  assert.equal(fake.asks(), 3, "remembered");
  await source.get(true);
  assert.equal(fake.asks(), 4, "asked again on refresh");
});

test("register_blocker names the MCP tools a check may use: read-only ones, and the opted-in ones per server", () => {
  assert.match(describeCheckMcpTools([]), /^MCP tools only if their server marks them read-only/);
  assert.match(describeCheckMcpTools(["mcp__GitLab__save_note", "mcp__GitLab__add_branch", "mcp__claude_ai_Gmail__create_draft"]),
    /read-only.*, and also GitLab: save_note, add_branch; claude_ai_Gmail: create_draft$/);
});

test("The read-only tools are those their servers mark read-only", () => {
  assert.deepEqual(readOnlyToolNames([
    { name: "GitLab", status: "connected", tools: [{ name: "get_job", annotations: { readOnly: true } }, { name: "save_note" }] },
    { name: "claude.ai Gmail", status: "connected", tools: [{ name: "search_threads", annotations: { readOnly: true } }] }
  ]), ["mcp__claude_ai_Gmail__search_threads", "mcp__GitLab__get_job"]);
});

test("The MCP servers of a new conversation come from its account's folder, and are remembered per account", async () => {
  const envs: Array<string | undefined> = [];
  const query = (({ options }: Parameters<QueryFunction>[0]) => {
    envs.push(options?.env?.CLAUDE_CONFIG_DIR);
    return { mcpServerStatus: async (): Promise<McpServerStatus[]> => [{ name: "GitLab", status: "connected", tools: [] }] };
  }) as unknown as QueryFunction;
  const source = new McpToolSource(query, { pollMs: 1 });
  await source.getInFolder("/work", [], false, "/accounts/work");
  await source.getInFolder("/work", []);
  await source.getInFolder("/work", [], false, "/accounts/work");
  assert.deepEqual(envs, ["/accounts/work", process.env.CLAUDE_CONFIG_DIR], "each account asked once");
});
