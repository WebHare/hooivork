/* The dialog of the /mcp command (see "MCP servers" in doc/conversations.md): the MCP servers of a conversation, or
   those a new conversation of the workspace gets. Per server its status, where it is configured, the error, and its
   tools (collapsed); a server that needs it can be signed in to (see mcpsignin.ts). /mcp <server> opens that
   server's tools and scrolls to it */

import { useEffect, useRef, useState } from "react";
import type { SignInStarted } from "../../server/mcpsignin.ts";
import { api, type API } from "../api.ts";
import { closeMcpDialog, useMcpRequest, type McpRequest } from "../mcp.ts";
import { Dialog } from "./Dialog.tsx";

type McpServers = Awaited<ReturnType<API["getMcpServers"]>>;
type McpServer = McpServers["servers"][number];

export function McpDialog() {
  const request = useMcpRequest();
  //keyed by the request: /mcp again shows afresh
  return request ? <ServersDialog key={JSON.stringify(request)} request={request} /> : null;
}

const statusLabels: Record<string, string> = {
  "connected": "connected",
  "needs-auth": "needs sign-in",
  "failed": "failed",
  "disabled": "disabled",
  "pending": "still connecting"
};

const scopeLabels: Record<string, string> = {
  user: "your user settings",
  project: "the project's .mcp.json",
  local: "your local settings for this project",
  claudeai: "claude.ai connector",
  plugin: "a plugin",
  managed: "managed settings",
  enterprise: "managed settings",
  dynamic: "added at start-up"
};

/** Whether `typed` names `server`: its name, or the name as in its tools' names (eg. claude_ai_Gmail), any case */
function namesServer(typed: string, server: McpServer) {
  const wanted = typed.toLowerCase();
  return server.name.toLowerCase() === wanted || server.name.replace(/[^A-Za-z0-9_-]/g, "_").toLowerCase() === wanted;
}

function ServersDialog({ request }: { request: McpRequest }) {
  const [result, setResult] = useState<McpServers | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const wanted = useRef<HTMLDetailsElement>(null);

  function load(refresh: boolean) {
    setLoading(true);
    setError("");
    api.getMcpServers({ workspaceId: request.workspaceId, ...request.convId && { convId: request.convId }, refresh })
      .then(setResult, (e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }
  useEffect(() => {
    load(false);
  }, []);

  const target = request.server && result ? result.servers.find(server => namesServer(request.server, server)) : undefined;
  //Not returned: Chromium's scrollIntoView() returns a promise, which React would take for a cleanup function
  useEffect(() => {
    wanted.current?.scrollIntoView({ block: "nearest" });
  }, [target]);

  const pending = result?.servers.some(server => server.status === "pending");
  return (
    <Dialog title="MCP servers" onClose={closeMcpDialog}>
      <div className="mcpservers">
        <div className="mcpservers__bar">
          <span className="hint">
            {!result ? "Asking Claude Code for the MCP servers… Servers that are still connecting can take some seconds."
              : result.live ? "As this conversation's Claude Code has them now."
              : `As Claude Code gets them in ${result.folder}: the next turn connects to these.`}
          </span>
          <button type="button" disabled={loading} onClick={() => load(true)}>{loading ? "Loading…" : "Refresh"}</button>
        </div>
        {error && <div className="error">Cannot list the MCP servers: {error}</div>}
        {request.server && result && !target && <div className="hint">There is no MCP server named '{request.server}'.</div>}
        {result && !result.servers.length && <div className="hint">There are no MCP servers here.</div>}
        {pending && <div className="hint">Some servers are still connecting: Refresh to ask again.</div>}
        {result && result.servers.length > 0 && <div className="mcpservers__list">
          {result.servers.map(server => (
            <details key={server.name} className="mcpservers__server" open={server === target} ref={server === target ? wanted : undefined}>
              <summary>
                <strong>{server.name}</strong>
                <span className={`mcpservers__status mcpservers__status--${server.status}`}>{statusLabels[server.status] ?? server.status}</span>
                <span className="hint">
                  {server.scope ? ` ${scopeLabels[server.scope] ?? server.scope}` : ""}
                  {server.status === "connected" ? ` · ${server.tools.length} tool${server.tools.length === 1 ? "" : "s"}` : ""}
                </span>
              </summary>
              <div className="mcpservers__details">
                {/* a claude.ai connector says so already */}
                {(server.transport && server.transport !== "claudeai-proxy" || server.url) && <div className="hint">{[server.transport, server.url].filter(Boolean).join(" · ")}</div>}
                {server.error && <div className="error">{server.error}</div>}
                {server.status === "needs-auth" && <SignIn request={request} server={server.name} onSignedIn={() => load(true)} />}
                {server.tools.map(tool => (
                  <div key={tool.name} className="mcpservers__tool">
                    <span>{tool.title}</span>
                    {tool.readOnly && <span className="blockertools__tag">read-only</span>}
                    {tool.destructive && <span className="blockertools__tag blockertools__tag--writes">destructive</span>}
                    {tool.description && <span className="hint"> {tool.description}</span>}
                  </div>
                ))}
              </div>
            </details>
          ))}
        </div>}
        {result && <div className="hint">Hooivork's own tools (the server 'hooivork') aren't listed: every conversation has them.</div>}
      </div>
    </Dialog>
  );
}

/** How often to ask how a sign-in is going */
const signInPollMs = 1500;

/** Signing in to a server that needs it: Sign in starts it (Claude Code runs the OAuth flow), then a link to the
    page to sign in on. Once Claude Code has the token, `onSignedIn` lists the servers again. When the provider sends
    the browser to localhost of the machine Hooivork runs on, which a browser elsewhere can't reach, the address you
    end up on can be pasted here. Closing the dialog stops a sign-in that is still waiting */
function SignIn({ request, server, onSignedIn }: { request: McpRequest; server: string; onSignedIn: () => void }) {
  const [flow, setFlow] = useState<SignInStarted | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pasted, setPasted] = useState("");

  async function start() {
    setBusy(true);
    setError("");
    try {
      const started = await api.startMcpSignIn({ workspaceId: request.workspaceId, ...request.convId && { convId: request.convId }, server, origin: location.origin });
      if (started.done)
        return onSignedIn();
      setFlow(started);
      //Still within the click's user activation, mostly: otherwise the link is there
      window.open(started.authUrl, "_blank", "noopener");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  //Ask how it goes while it waits for you; stop it when the dialog closes
  const waiting = flow && flow.callback !== "none" ? flow.id : null;
  useEffect(() => {
    if (!waiting)
      return;
    let over = false;
    const timer = setInterval(() => {
      api.getMcpSignIn({ id: waiting }).then(status => {
        if (over || status.state === "waiting")
          return;
        over = true;
        clearInterval(timer);
        setFlow(null);
        if (status.state === "done")
          onSignedIn();
        else
          setError(status.error ?? "The sign-in failed");
      }, () => { });
    }, signInPollMs);
    return () => {
      clearInterval(timer);
      if (!over)
        void api.cancelMcpSignIn({ id: waiting }).catch(() => { });
    };
  }, [waiting]);

  async function submitPasted() {
    setBusy(true);
    setError("");
    try {
      await api.submitMcpSignInCallback({ id: flow!.id, callbackUrl: pasted });
      setFlow(null);
      onSignedIn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!flow)
    return <div className="mcpservers__signin">
      <button type="button" disabled={busy} onClick={() => void start()}>{busy ? "Starting the sign-in…" : "Sign in"}</button>
      {error && <div className="error">{error}</div>}
    </div>;
  if (flow.callback === "none") //a claude.ai connector
    return <div className="mcpservers__signin">
      <div className="hint">Connect it on claude.ai: <a href={flow.authUrl} target="_blank" rel="noopener noreferrer">open the connector's page</a>. Then click Refresh.</div>
    </div>;
  return <div className="mcpservers__signin">
    <div className="hint">
      Sign in on <a href={flow.authUrl} target="_blank" rel="noopener noreferrer">the sign-in page</a> (opened in a new tab, if your browser allowed it).
      {flow.callback === "hooivork" ? " It sends you back to Hooivork; this updates by itself." : " This updates by itself once you have."}
    </div>
    {flow.callback === "localhost" && <>
      <div className="hint">This server sends you back to localhost of the machine Hooivork runs on. If you use Hooivork from another machine, that page can't be opened: copy its address from the address bar and paste it here.</div>
      <div className="mcpservers__paste">
        <input type="url" placeholder="http://localhost:…/callback?code=…" aria-label="The address you ended up on" value={pasted} onChange={e => setPasted(e.target.value)} />
        <button type="button" disabled={busy || !pasted.trim()} onClick={() => void submitPasted()}>Submit</button>
      </div>
    </>}
    <div><button type="button" onClick={() => { setFlow(null); }}>Cancel</button></div>
    {error && <div className="error">{error}</div>}
  </div>;
}
