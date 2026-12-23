/* Signing in to an MCP server from the MCP servers settings (see "MCP servers" in doc/conversations.md). Claude Code runs the
   OAuth flow itself: Hooivork starts one just for the sign-in, without a prompt, in the conversation's folders, and
   asks it with mcpAuthenticate() (a method of the SDK's Query that its types don't list). It answers with the
   address of the sign-in page, which the dialog links to, and how it gets the answer back:

   - "hooivork": the provider sends the browser back to Hooivork (GET /mcp-oauth/callback, see http.ts), which hands
     the address to Claude Code (mcpSubmitOAuthCallbackUrl). Hooivork passes its own address, as the browser reaches
     it, as redirectUri. That works from another machine too.
   - "localhost": the server didn't accept that (or has a fixed client id), so Claude Code waits on a port of
     localhost. That only works in a browser on the machine Hooivork runs on; from elsewhere you paste the address
     you ended up on into the dialog, which hands it to Claude Code the same way.
   - "none": a claude.ai connector, connected on claude.ai. Nothing to wait for.

   Claude Code stores the token for your user: every Claude Code started after it has it. The Claude Code of the
   sign-in is stopped once it is done, or after timeoutMs */

import { randomUUID } from "node:crypto";
import { query as sdkQuery, type McpServerStatus, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { getClaudeEnv } from "./claude.ts";
import type { QueryFunction } from "./conversations.ts";

/** How long a sign-in may take */
const timeoutMs = 10 * 60_000;
/** How long Claude Code may take to know the server (claude.ai connectors are fetched after it started) */
const listTimeoutMs = 20_000;
/** How often to look whether the server has connected, while Claude Code waits on localhost */
const pollMs = 1000;

/** The path the provider sends the browser back to */
export const callbackPath = "/mcp-oauth/callback";

/** What mcpAuthenticate() answers */
export interface McpAuthResult {
  authUrl?: string;
  /** False when the server needs nothing from you (it has a token already) */
  requiresUserAction?: boolean;
  /** Whether Claude Code waits for the provider to send the browser back */
  callbackExpected?: boolean;
  /** Where to: the redirectUri given ("custom"), or a port of localhost */
  redirectScheme?: "custom" | "localhost";
  /** The OAuth state of the flow, which the address sent back has too */
  state?: string;
}

/** What a sign-in needs of the SDK's Query. The SDK's has it (not in its types); a fake one in the tests may too */
type SignInQuery = ReturnType<QueryFunction> & {
  mcpServerStatus?: () => Promise<McpServerStatus[]>;
  mcpAuthenticate?: (serverName: string, redirectUri?: string) => Promise<McpAuthResult>;
  mcpSubmitOAuthCallbackUrl?: (serverName: string, callbackUrl: string) => Promise<unknown>;
};

export type SignInCallback = "hooivork" | "localhost" | "none";

export interface SignInStarted {
  id: string;
  /** The page to sign in on. Undefined when there was nothing to do */
  authUrl?: string;
  callback: SignInCallback;
  /** Already done: the server needed no sign-in */
  done: boolean;
}

export interface SignInStatus {
  state: "waiting" | "done" | "failed";
  error?: string;
}

interface Flow {
  id: string;
  server: string;
  abort: AbortController;
  claude: SignInQuery;
  /** The redirectUri Claude Code accepted, for the address the browser comes back to */
  redirectUri?: string;
  oauthState?: string;
  status: SignInStatus;
  timer: ReturnType<typeof setTimeout>;
  /** Called once when it is done (not when it failed) */
  onDone?: (server: string) => void;
}

export class McpSignIns {
  private query: QueryFunction;
  private flows = new Map<string, Flow>();
  private timeoutMs: number;
  private pollMs: number;

  constructor(query: QueryFunction = sdkQuery, { timeoutMs: timeout = timeoutMs, pollMs: poll = pollMs } = {}) {
    this.query = query;
    this.timeoutMs = timeout;
    this.pollMs = poll;
  }

  /** Start signing in to `server`, as Claude Code in `cwd` with `additionalDirectories` knows it. `configDir`: the
      configuration folder of the account (see accounts.ts), where Claude Code keeps the credentials; undefined for
      the default account. `redirectUri`: where the provider should send the browser back to (Hooivork's
      callbackPath, as the browser reaches it), if the server accepts it. `onDone` is called when it succeeded */
  async start({ cwd, additionalDirectories, configDir, server, redirectUri, onDone }: { cwd: string; additionalDirectories: string[]; configDir?: string; server: string; redirectUri?: string; onDone?: (server: string) => void }): Promise<SignInStarted> {
    const abort = new AbortController;
    //Claude Code waits for a first message that never comes, and is stopped once the sign-in is over
    const prompt: AsyncIterable<SDKUserMessage> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise(resolve => abort.signal.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true }))
      })
    };
    const claude = this.query({
      prompt,
      options: { abortController: abort, cwd, additionalDirectories, env: getClaudeEnv(configDir), persistSession: false }
    }) as SignInQuery;
    const flow: Flow = {
      id: randomUUID(),
      server,
      abort,
      claude,
      status: { state: "waiting" },
      timer: setTimeout(() => this.end(flow, { state: "failed", error: "The sign-in took too long. Try again." }), this.timeoutMs).unref(),
      onDone
    };
    this.flows.set(flow.id, flow);
    try {
      if (!claude.mcpServerStatus || !claude.mcpAuthenticate || !claude.mcpSubmitOAuthCallbackUrl)
        throw new Error("This version of the Agent SDK can't sign in to MCP servers");
      await this.waitForServer(claude, server);
      const result = await claude.mcpAuthenticate(server, redirectUri);
      if (result.requiresUserAction === false) {
        this.end(flow, { state: "done" });
        return { id: flow.id, callback: "none", done: true };
      }
      if (!result.authUrl)
        throw new Error("Claude Code didn't give a page to sign in on");
      if (!result.callbackExpected) { //a claude.ai connector: connected on claude.ai
        this.end(flow, { state: "done" }, false);
        return { id: flow.id, authUrl: result.authUrl, callback: "none", done: false };
      }
      flow.oauthState = result.state;
      if (result.redirectScheme === "custom")
        flow.redirectUri = redirectUri;
      else
        void this.waitForConnection(flow);
      return { id: flow.id, authUrl: result.authUrl, callback: flow.redirectUri ? "hooivork" : "localhost", done: false };
    } catch (e) {
      this.end(flow, { state: "failed", error: (e as Error).message });
      throw e;
    }
  }

  /** How a sign-in is going. Unknown ids (eg. from before a restart) have failed */
  getStatus(id: string): SignInStatus {
    return this.flows.get(id)?.status ?? { state: "failed", error: "This sign-in is no longer running. Try again." };
  }

  /** Hand Claude Code the address the provider sent the browser back to: pasted in the dialog (`id` given), or the
      request to Hooivork's callbackPath (found by its OAuth state). Resolves when Claude Code has the token, throws
      when that failed */
  async submitCallback(callbackUrl: string, id?: string): Promise<string> {
    let url: URL;
    try {
      url = new URL(callbackUrl.trim());
    } catch {
      throw new Error("That is not an address: copy the whole address from the address bar of the page you ended up on");
    }
    const state = url.searchParams.get("state");
    const flow = id ? this.flows.get(id) : [...this.flows.values()].find(f => f.oauthState && f.oauthState === state);
    if (!flow || flow.status.state !== "waiting")
      throw new Error("This sign-in is no longer running. Start it again from /mcp.");
    //The address as the provider sent it, to the redirectUri Claude Code gave it
    const sent = flow.redirectUri && !id ? `${flow.redirectUri}${url.search}` : url.href;
    try {
      await flow.claude.mcpSubmitOAuthCallbackUrl!(flow.server, sent);
    } catch (e) {
      //A wrong address leaves the sign-in waiting for the right one; a failed one has ended
      if (!/not accepted|missing authorization code/i.test((e as Error).message))
        this.end(flow, { state: "failed", error: (e as Error).message });
      throw e;
    }
    this.end(flow, { state: "done" });
    return flow.server;
  }

  /** Stop a sign-in */
  cancel(id: string) {
    const flow = this.flows.get(id);
    if (flow?.status.state === "waiting")
      this.end(flow, { state: "failed", error: "Cancelled" });
  }

  /** Stop every sign-in (the backend stops) */
  close() {
    for (const flow of this.flows.values())
      if (flow.status.state === "waiting")
        this.end(flow, { state: "failed", error: "Hooivork stopped" });
  }

  /** Wait until Claude Code knows the server: claude.ai connectors show up a moment after it started. Throws if it
      doesn't within listTimeoutMs */
  private async waitForServer(claude: SignInQuery, server: string) {
    const started = Date.now();
    for (;;) {
      if ((await claude.mcpServerStatus!()).some(s => s.name === server))
        return;
      if (Date.now() - started > listTimeoutMs)
        throw new Error(`There is no MCP server named '${server}' here`);
      await new Promise(resolve => setTimeout(resolve, Math.min(this.pollMs, 500)));
    }
  }

  /** While Claude Code waits on localhost: done once it has connected to the server */
  private async waitForConnection(flow: Flow) {
    while (flow.status.state === "waiting") {
      await new Promise(resolve => setTimeout(resolve, this.pollMs));
      if (flow.status.state !== "waiting")
        return;
      try {
        const server = (await flow.claude.mcpServerStatus!()).find(s => s.name === flow.server);
        if (server?.status === "connected")
          this.end(flow, { state: "done" });
      } catch {
        //Claude Code stopped: end() has run, or the timer will
      }
    }
  }

  /** `success`: call onDone when it's done (not for a claude.ai connector: it is connected later, on claude.ai) */
  private end(flow: Flow, status: SignInStatus, success = true) {
    if (flow.status.state !== "waiting")
      return;
    flow.status = status;
    clearTimeout(flow.timer);
    flow.abort.abort();
    if (status.state === "done" && success)
      flow.onDone?.(flow.server);
    //Kept a while, so the dialog can still ask how it went
    setTimeout(() => this.flows.delete(flow.id), 5 * 60_000).unref();
  }
}
