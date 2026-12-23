/* The dialog of the /mcp command (see "MCP servers" in doc/conversations.md): the MCP servers of a conversation, or
   those a new conversation of the workspace gets. A list with per server its status, where it is configured and the
   action that status asks for, and below it the details of the selected one: its address, error, tools and all
   actions. Signing in happens there too (see mcpsignin.ts). /mcp <server> selects that server */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SignInStarted } from "../../server/mcpsignin.ts";
import type { McpAction } from "../../server/mcptools.ts";
import { api, type API } from "../api.ts";
import { askConfirm } from "../confirm.ts";
import { closeMcpDialog, useMcpRequest, type McpRequest } from "../mcp.ts";
import { useStableCallback } from "../stablecallback.ts";
import { ContextMenu, type MenuItem, type MenuPosition } from "./ContextMenu.tsx";
import { Grid, type GridColumn } from "./Grid.tsx";

type McpServers = Awaited<ReturnType<API["getMcpServers"]>>;
type McpServer = McpServers["servers"][number];

export function McpDialog() {
  const request = useMcpRequest();
  //keyed by the request: /mcp again shows afresh
  return request ? <ServersDialog key={JSON.stringify(request)} request={request} /> : null;
}

/** The statuses, in the order the list has them: what needs you first */
const statuses: Array<{ status: string; label: string; filter?: boolean }> = [
  { status: "needs-auth", label: "Needs sign-in", filter: true },
  { status: "failed", label: "Failed", filter: true },
  { status: "pending", label: "Still connecting" },
  { status: "connected", label: "Connected" },
  { status: "disabled", label: "Disabled", filter: true }
];

const scopeLabels: Record<string, string> = {
  user: "User settings",
  project: "Project (.mcp.json)",
  local: "Local settings",
  claudeai: "claude.ai",
  plugin: "Plugin",
  managed: "Managed settings",
  enterprise: "Managed settings",
  dynamic: "Added at start-up"
};

const busyLabels: Record<McpAction, string> = {
  reconnect: "Reconnecting…",
  enable: "Enabling…",
  disable: "Disabling…",
  signOut: "Signing out…",
  clear: "Clearing…"
};

/** Whether `typed` names `server`: its name, or the name as in its tools' names (eg. claude_ai_Gmail), any case */
function namesServer(typed: string, server: McpServer) {
  const wanted = typed.toLowerCase();
  return server.name.toLowerCase() === wanted || server.name.replace(/[^A-Za-z0-9_-]/g, "_").toLowerCase() === wanted;
}

/** Whether Claude Code may keep a sign-in for it (as hasOwnSignIn in mcptools.ts). Whether it does, it doesn't tell */
function hasOwnSignIn(server: McpServer) {
  return (server.transport === "http" || server.transport === "sse") && server.scope !== "claudeai";
}

function statusOrder(server: McpServer) {
  const idx = statuses.findIndex(s => s.status === server.status);
  return idx < 0 ? statuses.length : idx;
}

const rowKey = (server: McpServer) => server.name;
const rowClass = (server: McpServer) => server.status === "disabled" ? "mcpservers__row--disabled" : undefined;

type ServerAction = McpAction | "signIn";

function ServersDialog({ request }: { request: McpRequest }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [result, setResult] = useState<McpServers | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const [filter, setFilter] = useState("");
  const [text, setText] = useState("");
  /** The action that runs. One at a time: each answers with the whole list */
  const [busy, setBusy] = useState<{ server: string; action: McpAction } | null>(null);
  /** What there is to say about the last action */
  const [note, setNote] = useState<{ server: string; text: string; error?: boolean } | null>(null);
  /** The server you're signing in to. Its sign-in goes on while you look at another server */
  const [signingIn, setSigningIn] = useState("");
  const [menu, setMenu] = useState<{ items: MenuItem[]; position: MenuPosition } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  const target = { workspaceId: request.workspaceId, ...request.convId && { convId: request.convId } };

  function show(servers: McpServers) {
    setResult(servers);
    setSigningIn(name => servers.servers.some(s => s.name === name && s.status === "needs-auth") ? name : "");
  }

  function load(refresh: boolean) {
    setLoading(true);
    setError("");
    api.getMcpServers({ ...target, refresh })
      .then(servers => {
        show(servers);
        if (!refresh && request.server)
          setSelected(servers.servers.find(server => namesServer(request.server, server))?.name ?? "");
      }, (e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }
  useEffect(() => {
    load(false);
  }, []);

  const act = useStableCallback(async (server: McpServer, action: ServerAction) => {
    const { name } = server;
    setSelected(name);
    setNote(null);
    if (action === "signIn")
      return setSigningIn(name);
    if (action === "signOut" && !await askConfirm(`Sign out of '${name}'?\n\nThis goes for all conversations that use the same Claude account.`, "Sign out"))
      return;
    if (action === "clear" && !await askConfirm(`Clear everything stored for signing in to '${name}'?\n\nThis signs you out and makes Claude Code forget what it knows about the server's sign-in, for all conversations that use the same Claude account. The server stays configured.`, "Clear"))
      return;
    if (signingIn === name)
      setSigningIn("");
    setBusy({ server: name, action });
    try {
      const servers = await api.changeMcpServer({ ...target, server: name, action });
      show(servers);
      if (action === "clear")
        setNote({ server: name, text: "The stored sign-in data has been cleared." });
      else if (action === "signOut" && servers.servers.find(s => s.name === name)?.status === "connected")
        setNote({ server: name, text: "It is still connected: it doesn't need a sign-in, or it has a key in its configuration." });
    } catch (e) {
      setNote({ server: name, text: (e as Error).message, error: true });
    } finally {
      setBusy(null);
    }
  });

  const blocked = Boolean(busy) || loading;

  /** The action the server's status asks for */
  function getMainAction(server: McpServer): { action: ServerAction; label: string } | null {
    switch (server.status) {
      case "needs-auth": return { action: "signIn", label: "Sign in" };
      case "failed": return { action: "reconnect", label: "Retry" };
      case "disabled": return { action: "enable", label: "Enable" };
      case "connected": return hasOwnSignIn(server) ? { action: "signOut", label: "Sign out" } : null;
      default: return null;
    }
  }

  function getMenu(server: McpServer): MenuItem[] {
    const disabled = server.status === "disabled";
    const item = (action: ServerAction, label: string, enabled = true): MenuItem => ({ label, action: () => void act(server, action), disabled: blocked || !enabled });
    return [
      ...server.status === "needs-auth" ? [item("signIn", "Sign in")] : [],
      item("reconnect", "Reconnect", !disabled),
      disabled ? item("enable", "Enable") : item("disable", "Disable"),
      ...hasOwnSignIn(server) ? ["separator" as const, item("signOut", "Sign out", server.status === "connected"), item("clear", "Clear stored state…")] : [],
      ...server.url ? ["separator" as const, { label: "Copy address", action: () => void navigator.clipboard.writeText(server.url!) }] : []
    ];
  }
  const rowMenu = useStableCallback(getMenu);

  const columns = useMemo<GridColumn<McpServer>[]>(() => [
    { key: "name", name: "Server", width: "1fr", minWidth: 140, render: s => <strong>{s.name}</strong>, title: s => s.name, sortValue: s => s.name },
    {
      key: "status", name: "Status", width: 135, sortValue: statusOrder,
      render: s => {
        const status = busy?.server === s.name ? "pending" : s.status;
        return <span className={`mcpservers__status mcpservers__status--${status}`}>
          {busy?.server === s.name ? busyLabels[busy.action] : statuses.find(known => known.status === s.status)?.label ?? s.status}
        </span>;
      }
    },
    { key: "scope", name: "Configured in", width: 150, render: s => scopeLabels[s.scope ?? ""] ?? s.scope ?? "", sortValue: s => scopeLabels[s.scope ?? ""] ?? s.scope ?? "" },
    { key: "tools", name: "Tools", width: 65, align: "end", render: s => s.status === "connected" ? s.tools.length : "–", sortValue: s => s.tools.length },
    {
      key: "actions", name: "", width: 120, minWidth: 110, align: "end",
      render: s => {
        const main = getMainAction(s);
        return <div className="mcpservers__actions">
          {main && <button type="button" disabled={blocked || signingIn === s.name} onClick={() => void act(s, main.action)}>{main.label}</button>}
          <button type="button" className="mcpservers__more" aria-label={`More actions for ${s.name}`} title="More actions" onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            setSelected(s.name);
            setMenu({ items: rowMenu(s), position: { x: rect.left, y: rect.bottom + 2 } });
          }}>⋯</button>
        </div>;
      }
    }
  ], [busy, blocked, signingIn, act, rowMenu]);

  const search = text.trim().toLowerCase();
  const rows = useMemo(() => (result?.servers ?? []).filter(server => (!filter || server.status === filter)
    && (!search || server.name.toLowerCase().includes(search) || server.tools.some(tool => tool.title.toLowerCase().includes(search)))), [result, filter, search]);
  //Without a selection in the list: the first one, as the list is sorted at first
  const current = rows.find(server => server.name === selected) ?? rows.toSorted((a, b) => statusOrder(a) - statusOrder(b)).at(0);
  const unknown = request.server && result && !result.servers.some(server => namesServer(request.server, server));
  const filters = [{ status: "", label: "All" }, ...statuses.filter(s => s.filter)]
    .map(f => ({ ...f, count: result?.servers.filter(s => !f.status || s.status === f.status).length ?? 0 }))
    .filter(f => !f.status || f.count || f.status === filter);

  return (
    <dialog ref={dialog} className="dialog mcpservers" aria-label="MCP servers" onCancel={closeMcpDialog}>
      <div className="mcpservers__header">
        <h2>MCP servers</h2>
        <span className="hint" title={result && !result.live ? result.folder : undefined}>
          {!result ? "" : result.live ? "As this conversation's Claude Code has them now" : `As the next turn gets them in ${result.folder}`}
        </span>
        <button type="button" disabled={blocked} onClick={() => load(true)}>{loading ? "Loading…" : "Refresh"}</button>
        <button type="button" className="settings__close" aria-label="Close" title="Close" onClick={closeMcpDialog}>✕</button>
      </div>
      <div className="mcpservers__filters">
        {filters.map(f => <button key={f.status} type="button" aria-pressed={filter === f.status} onClick={() => setFilter(f.status)}>{f.label} {f.count}</button>)}
        <input type="text" placeholder="Filter servers and tools" aria-label="Filter servers and tools" value={text} onChange={e => setText(e.target.value)} />
      </div>
      {error && <div className="error error--bar" onClick={() => setError("")}>Cannot list the MCP servers: {error}</div>}
      {unknown && <div className="mcpservers__notice hint">There is no MCP server named '{request.server}'.</div>}
      <Grid id="mcpservers" columns={columns} rows={rows} rowKey={rowKey} rowClass={rowClass} defaultSort={{ column: "status", direction: "ascending" }}
        selected={current?.name ?? ""} onSelect={setSelected} menu={rowMenu}
        empty={!result ? error ? "" : "Asking Claude Code for the MCP servers… Servers that are still connecting can take some seconds."
          : result.servers.length ? "No servers match" : "There are no MCP servers here"} />
      {current && <div className="mcpservers__details">
        <div className="mcpservers__detailsheader">
          <strong>{current.name}</strong>
          {current.status === "needs-auth" && <button type="button" className="primary" disabled={blocked || signingIn === current.name} onClick={() => void act(current, "signIn")}>Sign in</button>}
          {current.status === "disabled"
            ? <button type="button" disabled={blocked} onClick={() => void act(current, "enable")}>Enable</button>
            : <>
              <button type="button" disabled={blocked} onClick={() => void act(current, "reconnect")}>Reconnect</button>
              {current.status === "connected" && hasOwnSignIn(current) && <button type="button" disabled={blocked} onClick={() => void act(current, "signOut")}>Sign out</button>}
              <button type="button" disabled={blocked} onClick={() => void act(current, "disable")}>Disable</button>
            </>}
        </div>
        <div className="mcpservers__detailsbody" key={current.name}>
          {note?.server === current.name && <div className={note.error ? "error" : "hint"}>{note.text}</div>}
          {current.error && <div className="error">{current.error}</div>}
          <Details server={current} search={search} folder={result?.folder ?? ""} />
        </div>
      </div>}
      {/* Outside the details, so it goes on while you look at another server */}
      {signingIn && <div className="mcpservers__signin" hidden={current?.name !== signingIn}>
        <SignIn key={signingIn} request={request} server={signingIn} onSignedIn={() => load(true)} onCancel={() => setSigningIn("")} />
      </div>}
      <div className="mcpservers__footer hint">Hooivork's own tools (the server 'hooivork') aren't listed: every conversation has them.</div>
      {menu && <ContextMenu items={menu.items} position={menu.position} onClose={closeMenu} />}
    </dialog>
  );
}

function Details({ server, search, folder }: { server: McpServer; search: string; folder: string }) {
  //Only the tools you searched for, unless you searched for the server itself
  const tools = search && !server.name.toLowerCase().includes(search) ? server.tools.filter(tool => tool.title.toLowerCase().includes(search)) : server.tools;
  const connection = [server.transport === "claudeai-proxy" ? "claude.ai connector" : server.transport, server.url].filter(Boolean).join(" · ");
  return <>
    {connection && <div><span className="hint">Connection</span> {connection}</div>}
    {server.status === "disabled" && <div className="hint">Claude doesn't get its tools in {folder} while it is disabled there.</div>}
    {server.status === "connected" && <div>
      <div className="mcpservers__toolstitle">Tools ({tools.length === server.tools.length ? tools.length : `${tools.length} of ${server.tools.length}`})</div>
      <div className="mcpservers__tools">
        {tools.map(tool => (
          <div key={tool.name} className="mcpservers__tool">
            <code>{tool.title}</code>
            <span>
              {tool.readOnly && <span className="blockertools__tag">read-only</span>}
              {tool.destructive && <span className="blockertools__tag blockertools__tag--writes">destructive</span>}
            </span>
            <span className="hint" title={tool.description}>{tool.description}</span>
          </div>
        ))}
      </div>
    </div>}
  </>;
}

/** How often to ask how a sign-in is going */
const signInPollMs = 1500;

/** Signing in to a server that needs it, started when this is shown (Claude Code runs the OAuth flow): a link to the
    page to sign in on. Once Claude Code has the token, `onSignedIn` lists the servers again. When the provider sends
    the browser to localhost of the machine Hooivork runs on, which a browser elsewhere can't reach, the address you
    end up on can be pasted here. Closing the dialog stops a sign-in that is still waiting */
function SignIn({ request, server, onSignedIn, onCancel }: { request: McpRequest; server: string; onSignedIn: () => void; onCancel: () => void }) {
  const [flow, setFlow] = useState<SignInStarted | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pasted, setPasted] = useState("");
  const gone = useRef(false);

  async function start() {
    setBusy(true);
    setError("");
    try {
      const started = await api.startMcpSignIn({ workspaceId: request.workspaceId, ...request.convId && { convId: request.convId }, server, origin: location.origin });
      if (gone.current) { //cancelled, or the dialog closed, while it started
        if (!started.done && started.callback !== "none")
          void api.cancelMcpSignIn({ id: started.id }).catch(() => { });
        return;
      }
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

  useEffect(() => {
    gone.current = false;
    const timer = setTimeout(() => void start()); //not twice in React's StrictMode
    return () => {
      gone.current = true;
      clearTimeout(timer);
    };
  }, []);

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
    return <>
      {error ? <div className="error">{error}</div> : <div className="hint">Starting the sign-in…</div>}
      <div className="buttons">
        {error && <button type="button" disabled={busy} onClick={() => void start()}>Try again</button>}
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </>;
  if (flow.callback === "none") //a claude.ai connector
    return <>
      <div className="hint">Connect it on claude.ai: <a href={flow.authUrl} target="_blank" rel="noopener noreferrer">open the connector's page</a>. Then click Refresh.</div>
      <div><button type="button" onClick={onCancel}>Cancel</button></div>
    </>;
  return <>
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
    <div><button type="button" onClick={onCancel}>Cancel</button></div>
    {error && <div className="error">{error}</div>}
  </>;
}
