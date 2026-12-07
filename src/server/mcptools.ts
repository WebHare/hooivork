/* The MCP tools a blocker check could use, for the list in Settings > Blockers where you opt in to them (the setting
   blockerTools, see "Checking" under Blockers in doc/conversations.md). Asked from a Claude Code started just for
   this, without a prompt (as slashcommands.ts does), in your home folder with your settings: so the MCP servers of
   your user settings, not those of a project's .mcp.json. It waits until the servers have connected, at most
   timeoutMs. Remembered for a minute */

import { query as sdkQuery, type McpServerStatus, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { homedir } from "node:os";
import { getClaudeEnv } from "./claude.ts";
import type { QueryFunction } from "./conversations.ts";

/** How long the list is remembered */
const cacheMs = 60_000;
/** How long the servers may take to connect */
const timeoutMs = 20_000;
/** How often to ask whether they have */
const pollMs = 500;

/** An MCP server and its tools, as the settings list them */
export interface McpServerTools {
  name: string;
  /** "connected", or why its tools aren't known (eg. "failed", "needs-auth") */
  status: string;
  error?: string;
  tools: McpToolInfo[];
}

export interface McpToolInfo {
  /** The full name, mcp__<server>__<tool> */
  name: string;
  /** The tool's own name */
  title: string;
  /** The first line of its description */
  description: string;
  /** Whether the server says it only reads (the readOnlyHint annotation) */
  readOnly: boolean;
  /** Whether the server says it may destroy something (destructiveHint) */
  destructive: boolean;
}

/** What a Query needs for this. The SDK's Query has it; a fake one in the tests may too */
type StatusQuery = ReturnType<QueryFunction> & { mcpServerStatus?: () => Promise<McpServerStatus[]> };

/** A server's or tool's name as it is in the names Claude Code gives MCP tools: other characters than letters,
    digits, _ and - become _ (eg. "claude.ai Gmail" becomes claude_ai_Gmail) */
export function normalizeMcpName(name: string) {
  return name.replace(/[^A-Za-z0-9_-]/g, "_");
}

/** The servers as the settings list them: sorted by name, their tools too */
export function toServerTools(servers: readonly McpServerStatus[]): McpServerTools[] {
  return servers
    .map(server => ({
      name: server.name,
      status: server.status,
      ...(server.error ? { error: server.error.split("\n")[0].slice(0, 200) } : {}),
      tools: (server.tools ?? []).map(tool => ({
        name: `mcp__${normalizeMcpName(server.name)}__${normalizeMcpName(tool.name)}`,
        title: tool.name,
        description: (tool.description ?? "").trim().split("\n")[0].slice(0, 300),
        readOnly: Boolean(tool.annotations?.readOnly),
        destructive: Boolean(tool.annotations?.destructive)
      })).sort((a, b) => a.title.localeCompare(b.title))
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The full names of the tools that their servers mark read-only */
export function readOnlyToolNames(servers: readonly McpServerStatus[]): string[] {
  return toServerTools(servers).flatMap(server => server.tools.filter(tool => tool.readOnly).map(tool => tool.name));
}

export class McpToolSource {
  private query: QueryFunction;
  private cache: { at: number; servers: Promise<McpServerTools[]> } | null = null;
  private pollMs: number;

  constructor(query: QueryFunction = sdkQuery, { pollMs: poll = pollMs } = {}) {
    this.query = query;
    this.pollMs = poll;
  }

  /** The MCP servers of your settings and their tools. `refresh` asks again, also within the minute */
  get(refresh = false): Promise<McpServerTools[]> {
    if (!refresh && this.cache && Date.now() - this.cache.at < cacheMs)
      return this.cache.servers;
    const servers = this.ask().then(toServerTools);
    const entry = { at: Date.now(), servers };
    this.cache = entry;
    servers.catch(() => {
      if (this.cache === entry)
        this.cache = null; //try again next time
    });
    return servers;
  }

  private async ask(): Promise<McpServerStatus[]> {
    const abort = new AbortController;
    //Claude Code waits for a first message that never comes, and is stopped once it has answered
    const prompt: AsyncIterable<SDKUserMessage> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise(resolve => abort.signal.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true }))
      })
    };
    const started = Date.now();
    try {
      const claude = this.query({
        prompt,
        options: {
          abortController: abort,
          cwd: homedir(),
          //The same settings a check loads, so the same MCP servers
          settingSources: ["user", "project", "local"],
          env: getClaudeEnv(),
          persistSession: false
        }
      }) as StatusQuery;
      if (!claude.mcpServerStatus)
        throw new Error("This version of the Agent SDK can't list the MCP servers");
      for (;;) {
        const servers = await claude.mcpServerStatus();
        if (!servers.some(server => server.status === "pending") || Date.now() - started > timeoutMs)
          return servers;
        await new Promise(resolve => setTimeout(resolve, this.pollMs));
      }
    } finally {
      abort.abort();
    }
  }
}
