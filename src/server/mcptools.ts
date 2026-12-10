/* The MCP servers and their tools, asked from Claude Code (mcpServerStatus()). Waits until the servers have
   connected, at most timeoutMs. Two lists:

   - The MCP tools a blocker check could use, for the list in Settings > Blockers where you opt in to them (the
     setting blockerTools, see "Checking" under Blockers in doc/conversations.md). Asked from a Claude Code started
     just for this, without a prompt (as slashcommands.ts does), in your home folder with your settings: so the MCP
     servers of your user settings, not those of a project's .mcp.json. Remembered for a minute.
   - The MCP servers of a conversation, for the /mcp command (see "MCP servers" in doc/conversations.md): asked from
     the conversation's own Claude Code while one runs, otherwise from one started just for this in the folders the
     conversation (or a new one) runs in. Remembered per folder for a minute */

import { query as sdkQuery, type McpServerStatus, type Options, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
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
  /** "connected", or why its tools aren't known (eg. "failed", "needs-auth", "disabled", "pending") */
  status: string;
  error?: string;
  /** Where it is configured: user, project, local, claudeai, plugin, managed… Undefined if Claude Code doesn't say */
  scope?: string;
  /** How Claude Code talks to it: stdio, http, sse, claudeai-proxy… Undefined if Claude Code doesn't say */
  transport?: string;
  /** The address of an http or sse server */
  url?: string;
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
      ...(server.source ?? server.scope ? { scope: server.source ?? server.scope } : {}),
      ...(server.config?.type ? { transport: server.config.type } : {}),
      ...((server.config?.type === "http" || server.config?.type === "sse") && server.config.url ? { url: server.config.url } : {}),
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

/** Ask `status` until no server is pending any more, at most timeoutMs after `started` */
async function waitForServers(status: () => Promise<McpServerStatus[]>, poll: number, started = Date.now()): Promise<McpServerStatus[]> {
  for (;;) {
    const servers = await status();
    if (!servers.some(server => server.status === "pending") || Date.now() - started > timeoutMs)
      return servers;
    await new Promise(resolve => setTimeout(resolve, poll));
  }
}

/** The servers of a conversation as /mcp lists them: without the ones the SDK host runs in-process (Hooivork's own
    tools), which only a conversation's own Claude Code has */
function toConversationServers(servers: readonly McpServerStatus[]): McpServerTools[] {
  return toServerTools(servers.filter(server => server.source !== "sdk"));
}

interface CacheEntry {
  at: number;
  servers: Promise<McpServerTools[]>;
}

export class McpToolSource {
  private query: QueryFunction;
  /** By the folders asked in. "" is the list for the settings */
  private cache = new Map<string, CacheEntry>();
  private pollMs: number;

  constructor(query: QueryFunction = sdkQuery, { pollMs: poll = pollMs } = {}) {
    this.query = query;
    this.pollMs = poll;
  }

  /** The MCP servers of your settings and their tools. `refresh` asks again, also within the minute */
  get(refresh = false): Promise<McpServerTools[]> {
    //The same settings a check loads, so the same MCP servers
    return this.remember("", refresh, () => this.ask({ cwd: homedir(), settingSources: ["user", "project", "local"] }).then(toServerTools));
  }

  /** The MCP servers a conversation in `cwd` with `additionalDirectories` gets, from a Claude Code started for it
      with the settings a conversation has. `configDir`: the configuration folder of its account (see accounts.ts),
      undefined for the default account. `refresh` asks again, also within the minute */
  getInFolder(cwd: string, additionalDirectories: string[], refresh = false, configDir?: string): Promise<McpServerTools[]> {
    return this.remember(JSON.stringify([configDir ?? "", cwd, ...additionalDirectories]), refresh, () => this.ask({ cwd, additionalDirectories }, configDir).then(toConversationServers));
  }

  /** The MCP servers of a running Claude Code, through its `status` (its mcpServerStatus()). Not remembered: it is
      what that Claude Code has now */
  async getFromRunning(status: () => Promise<McpServerStatus[]>): Promise<McpServerTools[]> {
    return toConversationServers(await waitForServers(status, this.pollMs));
  }

  /** Forget what was remembered: eg. a server you signed in to has more tools now */
  forget() {
    this.cache.clear();
  }

  private remember(key: string, refresh: boolean, ask: () => Promise<McpServerTools[]>): Promise<McpServerTools[]> {
    const cached = this.cache.get(key);
    if (!refresh && cached && Date.now() - cached.at < cacheMs)
      return cached.servers;
    const servers = ask();
    const entry = { at: Date.now(), servers };
    this.cache.set(key, entry);
    servers.catch(() => {
      if (this.cache.get(key) === entry)
        this.cache.delete(key); //try again next time
    });
    return servers;
  }

  private async ask(options: Pick<Options, "cwd" | "additionalDirectories" | "settingSources">, configDir?: string): Promise<McpServerStatus[]> {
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
          ...options,
          abortController: abort,
          env: getClaudeEnv(configDir),
          persistSession: false
        }
      }) as StatusQuery;
      if (!claude.mcpServerStatus)
        throw new Error("This version of the Agent SDK can't list the MCP servers");
      return await waitForServers(() => claude.mcpServerStatus!(), this.pollMs, started);
    } finally {
      abort.abort();
    }
  }
}
