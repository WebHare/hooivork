/* The dialog of the /mcp command (see "MCP servers" in doc/conversations.md): the MCP servers of a conversation, or
   those a new conversation of the workspace gets. Per server its status, where it is configured, the error, and its
   tools (collapsed). Read-only. /mcp <server> opens that server's tools and scrolls to it */

import { useEffect, useRef, useState } from "react";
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
    api.getMcpServers({ taskId: request.taskId, ...request.convId && { convId: request.convId }, refresh })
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
                {server.status === "needs-auth" && <div className="hint">
                  {server.scope === "claudeai" ? "Connect it in the connector settings on claude.ai." : "Sign in from Claude Code in a terminal: run claude, then /mcp."}
                </div>}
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
