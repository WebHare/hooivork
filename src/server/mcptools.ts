/* The MCP servers and their tools, asked from Claude Code (mcpServerStatus()). Waits until the servers have
   connected, at most timeoutMs. Two lists:

   - The MCP tools a blocker check could use, for the list in Settings > Blockers where you opt in to them (the
     setting blockerTools, see "Checking" under Blockers in doc/conversations.md). Asked from a Claude Code started
     just for this, without a prompt (as slashcommands.ts does), in your home folder with your settings: so the MCP
     servers of your user settings, not those of a project's .mcp.json. Remembered for a minute.
   - The MCP servers of a conversation, for the /mcp command (see "MCP servers" in doc/conversations.md): asked from
     the conversation's own Claude Code while one runs, otherwise from one started just for this in the folders the
     conversation (or a new one) runs in. Remembered per folder for a minute

   It also changes a server for that command (change()): reconnect, enable or disable it, sign out of it, or clear
   everything Claude Code stored about it. Claude Code does it: the running one, or one started just for this */

import { query as sdkQuery, type McpServerStatus, type Options, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { findClaudeExecutable, getClaudeEnv } from "./claude.ts";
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

/** What a Query needs for this. The SDK's Query has it (mcpClearAuth isn't in its types); a fake one in the tests may
    too */
export interface McpControls {
  mcpServerStatus?: () => Promise<McpServerStatus[]>;
  reconnectMcpServer?: (serverName: string) => Promise<void>;
  toggleMcpServer?: (serverName: string, enabled: boolean) => Promise<void>;
  /** Signs out: revokes the token and forgets Claude Code's registration with the server's provider. It keeps the
      addresses of the provider that it found */
  mcpClearAuth?: (serverName: string) => Promise<unknown>;
}

/** What the MCP servers settings can do with a server. "clear" forgets all Claude Code stored for signing in to it, which is
    more than "signOut" */
export const mcpActions = ["reconnect", "enable", "disable", "signOut", "clear"] as const;
export type McpAction = typeof mcpActions[number];

/** Where Claude Code runs to list or change the servers */
export interface McpFolders {
  cwd: string;
  additionalDirectories: string[];
  /** The configuration folder of the account (see accounts.ts), undefined for the default account */
  configDir?: string;
}

/** Makes Claude Code forget all it stored for signing in to a server */
export type ClearStoredFunction = (server: string, cwd: string, configDir?: string) => Promise<void>;

/** `claude mcp logout`: removes the whole entry of the server, where mcpClearAuth() leaves a part of it. It also works
    for a server you aren't signed in to */
const clearStored: ClearStoredFunction = (server, cwd, configDir) => new Promise((resolve, reject) => {
  const exe = findClaudeExecutable();
  if (!exe)
    return reject(new Error(`Claude Code isn't installed for this system (${process.platform}-${process.arch})`));
  execFile(exe, ["mcp", "logout", "--", server], { cwd, env: getClaudeEnv(configDir), timeout: 30_000 }, (error, stdout, stderr) => {
    if (error)
      reject(new Error((stderr.trim() || stdout.trim() || error.message).slice(0, 500)));
    else
      resolve();
  });
});

/** Whether Claude Code keeps a sign-in for the server that you can remove here: not for a local command, nor for a
    claude.ai connector (its sign-in is kept on claude.ai) */
export function hasOwnSignIn(server: { transport?: string; scope?: string }) {
  return (server.transport === "http" || server.transport === "sse") && server.scope !== "claudeai";
}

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
  private clearStored: ClearStoredFunction;

  constructor(query: QueryFunction = sdkQuery, { pollMs: poll = pollMs, clearStored: clear = clearStored } = {}) {
    this.query = query;
    this.pollMs = poll;
    this.clearStored = clear;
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

  /** Do `action` with `server`, in the running Claude Code (`running`) or else in one started in `folders`. Resolves
      with the servers after it, as getFromRunning and getInFolder do */
  async change(server: string, action: McpAction, { cwd, additionalDirectories, configDir }: McpFolders, running?: McpControls | null): Promise<McpServerTools[]> {
    const run = async (claude: McpControls, started?: number) => {
      const status = () => {
        if (!claude.mcpServerStatus)
          throw new Error("This version of the Agent SDK can't list the MCP servers");
        return claude.mcpServerStatus();
      };
      const target = toConversationServers([await this.waitForServer(status, server)]).at(0);
      if (!target) //Hooivork's own
        throw new Error(`The MCP server '${server}' can't be changed`);
      if ((action === "signOut" || action === "clear") && !hasOwnSignIn(target))
        throw new Error(target.scope === "claudeai" ? `You sign out of '${server}' on claude.ai` : `Claude Code keeps no sign-in for '${server}'`);
      await this.runAction(claude, target.name, action, cwd, configDir);
      return toConversationServers(await waitForServers(status, this.pollMs, started));
    };
    try {
      return await (running ? run(running) : this.withClaude({ cwd, additionalDirectories }, configDir, run));
    } finally {
      this.forget(); //also when it failed: it may have done a part
    }
  }

  private async runAction(claude: McpControls, server: string, action: McpAction, cwd: string, configDir?: string) {
    if (!claude.reconnectMcpServer || !claude.toggleMcpServer || !claude.mcpClearAuth)
      throw new Error("This version of the Agent SDK can't change MCP servers");
    /** These throw when the server doesn't connect. That is no error of the action: the list shows its status */
    const connecting = async (promise: Promise<void>) => {
      try {
        await promise;
      } catch (e) {
        const status = (await claude.mcpServerStatus!()).find(s => s.name === server)?.status;
        if (status !== "failed" && status !== "needs-auth")
          throw e;
      }
    };
    if (action === "reconnect")
      await connecting(claude.reconnectMcpServer!(server));
    else if (action === "enable")
      await connecting(claude.toggleMcpServer!(server, true));
    else if (action === "disable")
      await claude.toggleMcpServer!(server, false);
    else if (action === "signOut")
      await claude.mcpClearAuth!(server);
    else {
      await this.clearStored(server, cwd, configDir);
      //It stays connected with what it had, until it connects again. Reconnecting would enable a disabled server
      if ((await claude.mcpServerStatus!()).find(s => s.name === server)?.status !== "disabled")
        await connecting(claude.reconnectMcpServer!(server));
    }
  }

  /** Wait until Claude Code knows the server: claude.ai connectors show up a moment after it started */
  private async waitForServer(status: () => Promise<McpServerStatus[]>, name: string): Promise<McpServerStatus> {
    const started = Date.now();
    for (;;) {
      const servers = await status();
      const server = servers.find(s => s.name === name);
      if (server)
        return server;
      if (Date.now() - started > timeoutMs)
        throw new Error(`There is no MCP server named '${name}' here`);
      await new Promise(resolve => setTimeout(resolve, this.pollMs));
    }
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

  private ask(options: Pick<Options, "cwd" | "additionalDirectories" | "settingSources">, configDir?: string): Promise<McpServerStatus[]> {
    return this.withClaude(options, configDir, (claude, started) => {
      if (!claude.mcpServerStatus)
        throw new Error("This version of the Agent SDK can't list the MCP servers");
      return waitForServers(() => claude.mcpServerStatus!(), this.pollMs, started);
    });
  }

  /** Start a Claude Code just for `run`, and stop it afterwards */
  private async withClaude<T>(options: Pick<Options, "cwd" | "additionalDirectories" | "settingSources">, configDir: string | undefined, run: (claude: McpControls, started: number) => Promise<T>): Promise<T> {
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
      }) as McpControls;
      return await run(claude, started);
    } finally {
      abort.abort();
    }
  }
}
