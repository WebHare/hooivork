/* The global settings (see shared/settings.ts and doc/settings.md) */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { models, permissionModes } from "../../shared/conversations.ts";
import { blockerMaxChecksRange, blockerMaxIntervalRange, blockerModels, getListenerError, lastUsed, getListenerHostHeader, normalizeListenerHost, type Listener, type Settings } from "../../shared/settings.ts";
import { chooseEditor } from "../../shared/editors.ts";
import { availableEditors } from "../editor.ts";
import { formatCommand, parseCommand } from "../../shared/commandline.ts";
import { parseSettingsYaml } from "../../shared/settingsyaml.ts";
import { api, type PluginInfo } from "../api.ts";
import { updatePlugin, usePlugins } from "../plugins.ts";
import { electron, thisBrowser } from "../electron.ts";
import { getNotificationSupport, type NotificationSupport, isNotificationsOn, requestNotificationPermission, setNotificationsOn, showTestNotification } from "../notifications.ts";
import { saveSettings, useSettings } from "../settings.ts";
import { askToRestart, describeRestartImpact, useRestartImpact, waitForNewBackend } from "../restart.ts";
import { askConfirm } from "../confirm.ts";
import { getMacroError, macroUsesText, maxMacroNameLength, type Macro } from "../../shared/macros.ts";
import type { McpRequest } from "../mcp.ts";
import { useAccountInfo } from "./AccountSelect.tsx";
import { McpSettings } from "./McpSettings.tsx";
import { AccountUsageSummary } from "./UsageMeter.tsx";
import { useAllUsage } from "../usage.ts";
import { defaultAccountTitle } from "../../shared/settings.ts";

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

const sendKeyOptions: Array<{ value: Settings["sendKey"]; label: string }> = [
  { value: "mod-enter", label: `${isMac ? "⌘Enter" : "Ctrl+Enter"} sends, Enter starts a new line` },
  { value: "enter", label: "Enter sends, Shift+Enter starts a new line" }
];

/** The hint below the notifications setting. In the Electron app the page has the permission already, but macOS
    still decides whether it shows them (and the waiting count on the dock icon) */
const notificationHints: Record<NotificationSupport, string> = electron
  ? {
    granted: `This setting is kept in this app, not for every browser.${isMac ? " macOS only shows them, and the number of conversations waiting for you on the dock icon, if Hooivork may show notifications in System Settings > Notifications." : ""}`,
    default: "You'll be asked whether Hooivork may show notifications. This setting is kept in this app.",
    denied: "Notifications from Hooivork are blocked. This setting is kept in this app.",
    unsupported: "This app can't show notifications."
  }
  : {
    granted: "This setting is kept in this browser, not for every browser.",
    default: "Your browser will ask whether Hooivork may show notifications. This setting is kept in this browser.",
    denied: "Your browser blocks notifications from Hooivork. Allow them in the browser's settings for this site, then open Settings again.",
    unsupported: "This browser can't show notifications for this page. Browsers only allow them for https pages or pages on localhost."
  };

interface Page {
  key: string;
  title: string;
  /** Not for the MCP servers page, see SettingsDialog */
  render?: () => ReactNode;
}

/** The pages of the dialog, in the order of its sidebar: General, Accounts, MCP servers, Blockers, Plugins, Listeners, Macros, a page
    for each enabled plugin that has settings, and About */
function getPages(plugins: PluginInfo[]): Page[] {
  return [
    { key: "general", title: "General", render: () => <GeneralSettings /> },
    { key: "accounts", title: "Accounts", render: () => <AccountsSettings /> },
    { key: "mcp", title: "MCP servers" },
    { key: "blockers", title: "Blockers", render: () => <BlockerSettings /> },
    { key: "plugins", title: "Plugins", render: () => <PluginsSettings /> },
    { key: "listeners", title: "Listeners", render: () => <ListenersSettings /> },
    { key: "macros", title: "Macros", render: () => <MacrosSettings /> },
    ...plugins.filter(p => p.enabled && (p.settingFields.length || p.settingsActions.length)).map(p => ({
      key: `plugin:${p.name}`, title: p.title, render: () => <PluginSettings key={p.name} name={p.name} />
    })),
    { key: "about", title: "About", render: () => <AboutPage /> }
  ];
}

/** The settings dialog, like macOS Settings: a sidebar with pages on the left, and every change applies right away
    (there is no OK or Cancel). `mcp`: whose MCP servers that page shows. `only`: just the initial page, without the
    sidebar */
export function SettingsDialog({ initialPage = "general", mcp, only = false, onClose }: { initialPage?: string; mcp: McpRequest; only?: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState(initialPage);
  const pages = getPages(usePlugins());
  /** The MCP servers are only asked for once you look at that page. After that it stays there, hidden: a sign-in goes on
      while you look at another page */
  const [mcpOpened, setMcpOpened] = useState(initialPage === "mcp");
  /** Whose, when the dialog opened: the selection may change behind it */
  const [mcpRequest] = useState(mcp);

  function openPage(key: string) {
    setPage(key);
    if (key === "mcp")
      setMcpOpened(true);
  }

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  const current = pages.find(p => p.key === page) ?? pages[0];

  return (
    <dialog ref={dialog} className="dialog settings" onCancel={onClose} aria-label="Settings">
      {!only && <nav className="settings__sidebar" aria-label="Settings pages">
        {pages.map(p => (
          <button key={p.key} type="button" className={`settings__page${p.key === page ? " settings__page--current" : ""}`}
            aria-current={p.key === page ? "page" : undefined} onClick={() => openPage(p.key)}>
            {p.title}
          </button>
        ))}
      </nav>}
      <div className="settings__main">
        <div className="settings__header">
          <h2>{current.title}</h2>
          <button type="button" className="settings__close" aria-label="Close" title="Close" onClick={onClose}>✕</button>
        </div>
        {mcpOpened && <div className="mcpservers" hidden={current.key !== "mcp"}><McpSettings request={mcpRequest} /></div>}
        {current.render && <div className="settings__content">{current.render()}</div>}
      </div>
    </dialog>
  );
}

/** Settings that apply everywhere. Each change is saved right away */
function GeneralSettings() {
  const settings = useSettings();
  const editors = availableEditors(usePlugins());
  const editor = chooseEditor(editors, settings.editor);
  const [support, setSupport] = useState(getNotificationSupport);
  const [notify, setNotify] = useState(() => isNotificationsOn() && support === "granted");
  const [testResult, setTestResult] = useState("");
  const [error, setError] = useState("");

  async function toggleNotify(on: boolean) {
    //Ask for permission right away: browsers only allow that in response to a click
    const newSupport = on ? await requestNotificationPermission() : support;
    setSupport(newSupport);
    const enabled = on && newSupport === "granted";
    setNotify(enabled);
    setNotificationsOn(enabled);
  }

  function changeSendKey(sendKey: Settings["sendKey"]) {
    setError("");
    saveSettings({ sendKey }).catch((e: Error) => setError(e.message));
  }

  function changeChat(changes: Partial<Pick<Settings, "collapseToolCalls" | "showThinking" | "promptSuggestions">>) {
    setError("");
    saveSettings(changes).catch((e: Error) => setError(e.message));
  }

  function changeEditor(editor: Settings["editor"]) {
    setError("");
    saveSettings({ editor }).catch((e: Error) => setError(e.message));
  }

  function changeNewConversation(changes: Partial<Pick<Settings, "newConversationPermissionMode" | "newConversationModel">>) {
    setError("");
    saveSettings(changes).catch((e: Error) => setError(e.message));
  }

  return <>
    <fieldset className="field">
      <legend className="field__label">Sending a message</legend>
      {sendKeyOptions.map(o => (
        <label key={o.value} className="radio">
          <input type="radio" name="sendkey" checked={settings.sendKey === o.value} onChange={() => changeSendKey(o.value)} />
          {o.label}
        </label>
      ))}
    </fieldset>
    <fieldset className="field">
      <legend className="field__label">Chat</legend>
      <label className="checkbox">
        <input type="checkbox" checked={settings.collapseToolCalls} onChange={e => changeChat({ collapseToolCalls: e.target.checked })} />
        Collapse consecutive tool calls into one line with a summary, eg. "Read 3 files, ran 2 commands"
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={settings.showThinking} onChange={e => changeChat({ showThinking: e.target.checked })} />
        Show Claude's thinking, as a summary you can expand
      </label>
      <div className="hint">Claude Code only asks for the summaries while this is on: a conversation gets them from its next turn on (a turn that is running, or that background tasks keep going, doesn't). Earlier turns mostly have none.</div>
      <label className="checkbox">
        <input type="checkbox" checked={settings.promptSuggestions} onChange={e => changeChat({ promptSuggestions: e.target.checked })} />
        Suggest the next prompt in the message box (Tab to accept)
      </label>
      <div className="hint">Claude Code suggests one after most turns, from a conversation's next turn on. It stays off if you turned it off in Claude Code's own settings (promptSuggestionEnabled).</div>
    </fieldset>
    <fieldset className="field">
      <legend className="field__label">New conversations</legend>
      <div className="settings__choices">
        <label htmlFor="setting-newConversationModel">Model</label>
        <select id="setting-newConversationModel" value={settings.newConversationModel} onChange={e => changeNewConversation({ newConversationModel: e.target.value })}>
          <option value={lastUsed}>Last used</option>
          <option value="">(default model)</option>
          {models.map(([model, title]) => <option key={model} value={model}>{title}</option>)}
        </select>
        <label htmlFor="setting-newConversationPermissionMode">Permission mode</label>
        <select id="setting-newConversationPermissionMode" value={settings.newConversationPermissionMode} onChange={e => changeNewConversation({ newConversationPermissionMode: e.target.value })}>
          <option value={lastUsed}>Last used</option>
          <option value="">(default mode)</option>
          {permissionModes.map(mode => <option key={mode} value={mode}>{mode}</option>)}
        </select>
      </div>
      <div className="hint">
        What a new conversation starts with. "Last used" keeps the last choice in the footer below the message box (remembered in {thisBrowser}). With any other value every new conversation starts with it: a different choice in the footer then only applies to the next conversation you start.
      </div>
    </fieldset>
    <fieldset className="field">
      <legend className="field__label">Open in editor</legend>
      {editors.length > 1
        ? editors.map(e => (
          <label key={e.id} className="radio">
            <input type="radio" name="editor" checked={editor === e} onChange={() => changeEditor(e.id)} />
            {e.title}
          </label>
        ))
        : <div>{editor ? `Files open in ${editor.title}.` : "There is no editor to open files in."}</div>}
      <div className="hint">
        The editor that opens a file you open from the chat (Open in editor, or Cmd/Ctrl+click on a file link). Plugins add the editors: enable one on the Plugins page to add its editor here. In the VS Code extension the file always opens in VS Code itself.
      </div>
    </fieldset>
    <fieldset className="field">
      <legend className="field__label">Notifications</legend>
      <label className="checkbox">
        <input type="checkbox" checked={notify} disabled={support === "unsupported" || support === "denied"} onChange={e => void toggleNotify(e.target.checked)} />
        Show a desktop notification when Claude needs you or is done, or a command finishes, while you aren't looking at Hooivork
      </label>
      <div className="hint">{notificationHints[support]}</div>
      {support === "granted" && <div><button type="button" onClick={() => {
        setTestResult("Sending…");
        void showTestNotification().then(setTestResult);
      }}>Send a test notification</button></div>}
      {testResult && <div className="hint">{testResult}</div>}
    </fieldset>
    {error && <div className="error">{error}</div>}
  </>;
}

const subscriptionTitles: Record<string, string> = { pro: "Pro", max: "Max", team: "Team", enterprise: "Enterprise" };

/** The Claude accounts (see "Accounts" in doc/settings.md): the default one, and the ones you add. A change applies
    right away. The login statuses are asked again when you come back to the window (eg. after logging in in
    Terminal) */
function AccountsSettings() {
  const settings = useSettings();
  const usage = useAllUsage();
  const { accounts: infos, error: loadError, reload } = useAccountInfo();
  const [editing, setEditing] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [editDir, setEditDir] = useState("");
  const [title, setTitle] = useState("");
  const [configDir, setConfigDir] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loginCommand, setLoginCommand] = useState("");

  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, []);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    if (await act(() => api.addAccount({ title, configDir }))) {
      setTitle("");
      setConfigDir("");
    }
  }

  async function login(id: string) {
    setLoginCommand("");
    await act(async () => {
      const result = await api.loginAccount({ id });
      if (!result.opened)
        setLoginCommand(result.command);
    });
  }

  const rows = [{ id: "", title: defaultAccountTitle, configDir: "" }, ...settings.accounts];

  return <>
    <div className="hint">Each account is a Claude Code configuration folder, with its own login, settings, skills, plugins, MCP servers and conversation history. A workspace chooses its account in its properties; a workspace without a choice uses the default account, the folder Hooivork was started with.</div>
    <div className="field">
      <div className="field__label">Accounts</div>
      <table className="accounts">
        <tbody>
          {rows.map(account => {
            const info = infos?.find(i => i.id === account.id);
            const status = info?.status;
            if (editing && editing === account.id)
              return (
                <tr key={account.id}>
                  <td colSpan={3} className="accounts__editing">
                    <form className="accounts__edit" onSubmit={e => {
                      e.preventDefault();
                      void act(() => api.updateAccount({ id: account.id, title: editTitle, configDir: editDir })).then(ok => ok && setEditing(""));
                    }}>
                      <input type="text" aria-label="Title" value={editTitle} onChange={e => setEditTitle(e.target.value)} autoFocus />
                      <input type="text" aria-label="Configuration folder" value={editDir} spellCheck={false} onChange={e => setEditDir(e.target.value)} />
                      <button type="submit" disabled={busy}>Save</button>
                      <button type="button" onClick={() => setEditing("")}>Cancel</button>
                    </form>
                    <div className="hint">The workspaces that use this account start their new conversations in the new folder; the conversations they have stay with the old one.</div>
                  </td>
                </tr>
              );
            return (
              <tr key={account.id}>
                <td>
                  <strong>{account.title}</strong>
                  <div className="hint"><code>{info?.path ?? account.configDir}</code></div>
                </td>
                <td className="accounts__status">
                  <div>
                    {!info ? <span className="hint">{loadError || "Checking the login…"}</span>
                      : status?.loggedIn
                        ? <span className="accounts__ok">Logged in{status.email ? ` as ${status.email}` : ""}{subscriptionTitles[status.subscription] ? ` · ${subscriptionTitles[status.subscription]}` : status.subscription ? ` · ${status.subscription}` : ""}</span>
                        : <span className="error">{info.statusError ? `Cannot check the login: ${info.statusError}` : "Not logged in"}</span>}
                    {info && <span className="hint"> · {info.workspaces === 0 ? "not used" : info.workspaces === 1 ? "1 workspace" : `${info.workspaces} workspaces`}</span>}
                  </div>
                  {status?.loggedIn && <AccountUsageSummary usage={usage[account.id] ?? null} />}
                </td>
                <td className="accounts__actions">
                  {info && !status?.loggedIn && <button type="button" disabled={busy} onClick={() => void login(account.id)}>Log in…</button>}
                  {account.id && <>
                    <button type="button" disabled={busy} onClick={() => {
                      setEditing(account.id);
                      setEditTitle(account.title);
                      setEditDir(account.configDir);
                    }}>Edit</button>
                    <button type="button" disabled={busy || Boolean(info?.workspaces)} title={info?.workspaces ? "Choose another account for the workspaces that use it first" : undefined}
                      onClick={() => void act(() => api.removeAccount({ id: account.id }))}>Remove</button>
                  </>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="hint">Log in… opens Terminal running <code>claude auth login</code> with the account's folder. The login is checked again when you come back to this window. Removing an account doesn't remove its folder; its conversations stay with it.</div>
      {loginCommand && <div className="hint">Run this in a terminal to log in: <code>{loginCommand}</code></div>}
    </div>
    <form className="field accounts__form" onSubmit={e => {
      e.preventDefault();
      void add();
    }}>
      <div className="field__label">Add an account</div>
      <div className="accounts__add">
        <input type="text" aria-label="Title" placeholder="Title, eg. Work" value={title} onChange={e => setTitle(e.target.value)} />
        <input type="text" aria-label="Configuration folder" placeholder="Configuration folder, eg. ~/.claude-work" value={configDir} spellCheck={false} autoComplete="off"
          onChange={e => setConfigDir(e.target.value)} />
        <button type="submit" disabled={busy || !title.trim() || !configDir.trim()}>Add</button>
      </div>
      <div className="hint">A folder that doesn't exist yet is created; log in to it afterwards. Copy your settings.json and skills into it if the account should have them too.</div>
    </form>
    {error && <div className="error">{error}</div>}
  </>;
}

/** How blockers are checked (see "Blockers" in doc/conversations.md). A number is saved when it loses the focus or on
    Enter */
function BlockerSettings() {
  const settings = useSettings();
  const [error, setError] = useState("");

  function save(changes: Partial<Settings>) {
    setError("");
    saveSettings(changes).catch((e: Error) => setError(e.message));
  }

  function numberField(key: "blockerMaxChecks" | "blockerMaxInterval", label: string, [min, max]: readonly [number, number], hint: string) {
    const commit = (text: string) => {
      const value = Number(text);
      if (value !== settings[key])
        save({ [key]: value });
    };
    return (
      <div className="field">
        <label className="field__label" htmlFor={`setting-${key}`}>{label}</label>
        {/* keyed by the stored value: a change elsewhere (another browser) shows up */}
        <input key={settings[key]} id={`setting-${key}`} type="number" min={min} max={max} step={1} defaultValue={settings[key]}
          onBlur={e => commit(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter")
              commit(e.currentTarget.value);
          }} />
        <div className="hint">{hint}</div>
      </div>
    );
  }

  return <>
    <div className="hint">A conversation marked with /blocked &lt;what&gt; is checked on a schedule, by a model that may only read and doesn't see the conversation. After each check that finds it still blocked the interval doubles, up to the longest interval.</div>
    {numberField("blockerMaxChecks", "Maximum number of checks", blockerMaxChecksRange,
      `A blocker stops after this many checks (${blockerMaxChecksRange[0]} to ${blockerMaxChecksRange[1]}); you can resume it. Also how many checks of a blocker keep their full history.`)}
    {numberField("blockerMaxInterval", "Longest interval between checks (minutes)", blockerMaxIntervalRange,
      `The backoff stops growing here (${blockerMaxIntervalRange[0]} to ${blockerMaxIntervalRange[1]} minutes). Applies to new blockers, and to checks scheduled from now on.`)}
    <div className="field">
      <label className="field__label" htmlFor="setting-blockerModel">Model for the checks</label>
      <select id="setting-blockerModel" value={settings.blockerModel} onChange={e => save({ blockerModel: e.target.value as Settings["blockerModel"] })}>
        {blockerModels.map(([model, title]) => <option key={model} value={model}>{title}</option>)}
      </select>
      <div className="hint">A smaller model costs less; a larger one is better at checks that need several steps.</div>
    </div>
    <BlockerToolSettings save={save} />
    {error && <div className="error">{error}</div>}
  </>;
}

type McpServerTools = Awaited<ReturnType<typeof api.listMcpTools>>[number];

/** The MCP tools a check may use: those their servers mark read-only always, the others only when you tick them (the
    setting blockerTools), as checkboxes per server. Listing them starts the MCP servers of your Claude Code
    settings, so they're loaded when the page opens and with Refresh */
function BlockerToolSettings({ save }: { save: (changes: Partial<Settings>) => void }) {
  const settings = useSettings();
  const [servers, setServers] = useState<McpServerTools[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState("");
  const chosen = new Set(settings.blockerTools);

  function load(refresh: boolean) {
    setLoading(true);
    setLoadError("");
    api.listMcpTools({ refresh })
      .then(setServers, (e: Error) => setLoadError(e.message))
      .finally(() => setLoading(false));
  }
  useEffect(() => load(false), []);

  function toggle(names: string[], on: boolean) {
    const next = new Set(chosen);
    for (const name of names)
      if (on)
        next.add(name);
      else
        next.delete(name);
    save({ blockerTools: [...next] });
  }

  const needle = filter.trim().toLowerCase();
  const matches = (name: string, description: string) => !needle || name.toLowerCase().includes(needle) || description.toLowerCase().includes(needle);
  const known = new Set(servers?.flatMap(server => server.tools.filter(tool => !tool.readOnly).map(tool => tool.name)) ?? []);
  const missing = servers ? settings.blockerTools.filter(name => !known.has(name)) : [];

  return (
    <fieldset className="field">
      <legend className="field__label">Tools for the checks</legend>
      <div className="hint">A check may always read files and web pages, run git, gh, glab and curl commands that only read, and use the MCP tools that their server marks read-only. Tick the other MCP tools it may use too; all others are refused, whatever your Claude Code settings allow. Claude is told which ones there are, when it registers a blocker. A check is told to only read, but a ticked tool that can change something isn't stopped from doing so.</div>
      <div className="blockertools__bar">
        <input type="search" placeholder="Filter tools" aria-label="Filter tools" value={filter} onChange={e => setFilter(e.target.value)} />
        <button type="button" disabled={loading} onClick={() => load(true)}>{loading ? "Loading…" : "Refresh"}</button>
      </div>
      {loadError && <div className="error">Cannot list the MCP tools: {loadError}</div>}
      {!servers && loading && <div className="hint">Starting the MCP servers of your Claude Code settings…</div>}
      {servers && !servers.length && <div className="hint">Your Claude Code settings have no MCP servers.</div>}
      {servers?.map(server => {
        const readOnly = server.tools.filter(tool => tool.readOnly);
        const others = server.tools.filter(tool => !tool.readOnly);
        const shown = others.filter(tool => matches(tool.name, tool.description));
        const shownReadOnly = readOnly.filter(tool => matches(tool.name, tool.description));
        const count = others.filter(tool => chosen.has(tool.name)).length;
        if (needle && !shown.length && !shownReadOnly.length)
          return null;
        return (
          <details key={server.name} className="blockertools__server" open={Boolean(needle) || count > 0}>
            <summary>
              <strong>{server.name}</strong>
              {server.status !== "connected" ? <span className="hint"> {server.status}{server.error ? `: ${server.error}` : ""}</span>
                : <span className="hint"> {readOnly.length} read-only, always allowed{others.length ? ` · ${count} of ${others.length} others allowed` : ""}</span>}
            </summary>
            {count > 0 && <div className="blockertools__actions">
              <button type="button" onClick={() => toggle(others.map(tool => tool.name), false)}>Allow none of the others</button>
            </div>}
            {shown.map(tool => (
              <label key={tool.name} className="checkbox blockertools__tool" title={tool.description}>
                <input type="checkbox" checked={chosen.has(tool.name)} onChange={e => toggle([tool.name], e.target.checked)} />
                <span>{tool.title}</span>
                <span className="blockertools__tag blockertools__tag--writes">{tool.destructive ? "destructive" : "may change"}</span>
              </label>
            ))}
            {shownReadOnly.length > 0 && <div className="hint blockertools__tool">Read-only: {shownReadOnly.map(tool => tool.title).join(", ")}</div>}
          </details>
        );
      })}
      {missing.length > 0 && <div className="blockertools__server">
        <div className="hint">Allowed, but not offered by your MCP servers now (eg. from a project's .mcp.json, or a server that didn't connect), or read-only by now:</div>
        {missing.map(name => (
          <label key={name} className="checkbox blockertools__tool">
            <input type="checkbox" checked onChange={() => toggle([name], false)} />
            <span>{name}</span>
          </label>
        ))}
      </div>}
    </fieldset>
  );
}

type ListenerInfo = Awaited<ReturnType<typeof api.getListeners>>;

/** Whether a listener's host is only reachable from this machine */
function isLoopback(host: string) {
  return host === "localhost" || host === "::1" || /^127\./.test(host);
}

/** The extra addresses the backend listens on (the `listeners` setting), next to the one of config.yml. A change
    applies right away */
function ListenersSettings() {
  const settings = useSettings();
  const [info, setInfo] = useState<ListenerInfo | null>(null);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const stored = JSON.stringify(settings.listeners);

  //Fetch the states again when the listeners change, also in another browser
  useEffect(() => {
    api.getListeners().then(setInfo, (e: Error) => setError(e.message));
  }, [stored]);

  async function save(listeners: Listener[]) {
    setBusy(true);
    setError("");
    try {
      await saveSettings({ listeners });
      setInfo(await api.getListeners());
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    const listener = { host: normalizeListenerHost(host), port: Number(port.trim() || NaN) };
    const problem = getListenerError(listener);
    if (problem)
      return setError(problem);
    const key = getListenerHostHeader(listener);
    if (settings.listeners.some(l => getListenerHostHeader(l) === key) || (info?.main && getListenerHostHeader(info.main) === key))
      return setError(`Hooivork already listens on ${key}`);
    if (await save([...settings.listeners, listener])) {
      setHost("");
      setPort("");
    }
  }

  async function retry() {
    setBusy(true);
    setError("");
    try {
      const listeners = await api.retryListeners();
      setInfo(current => current && { ...current, listeners });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const statuses = new Map(info?.listeners.map(l => [getListenerHostHeader(l), l]));
  const anyFailed = info?.listeners.some(l => l.state === "failed");

  return <>
    <div className="hint">Hooivork can listen on more addresses than the one in config.yml, eg. a name on a VPN. Every address needs the access token: log in there by opening the URL Hooivork printed at startup with this address instead. A change applies right away; removing an address cuts off the browsers connected through it.</div>
    <div className="listeners-warning">Whoever can reach an address gets a shell as you once they have the token, and the connection isn't encrypted (plain http). Only add addresses on networks you trust, such as a VPN.</div>
    <div className="field">
      <div className="field__label">Addresses</div>
      <table className="listeners">
        <tbody>
          {info?.main && <tr>
            <td><code>http://{getListenerHostHeader(info.main)}/</code></td>
            <td className="hint">From config.yml</td>
            <td />
          </tr>}
          {settings.listeners.map(listener => {
            const key = getListenerHostHeader(listener);
            const status = statuses.get(key);
            return (
              <tr key={key}>
                <td><code>http://{key}/</code></td>
                <td className={status?.state === "failed" ? "error" : "hint"}>
                  {!status ? "…" : status.state === "failed" ? `Failed: ${status.error}` : isLoopback(listener.host) ? "Listening" : "Listening (reachable from the network)"}
                </td>
                <td><button type="button" disabled={busy} onClick={() => void save(settings.listeners.filter(l => l !== listener))}>Remove</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {anyFailed && <div><button type="button" disabled={busy} onClick={() => void retry()}>Try again</button></div>}
    </div>
    <form className="field" onSubmit={e => {
      e.preventDefault();
      void add();
    }}>
      <div className="field__label">Add an address</div>
      <div className="listeners__add">
        <input type="text" aria-label="Host name or IP address" placeholder="Host name or IP address" value={host} spellCheck={false} autoComplete="off"
          onChange={e => setHost(e.target.value)} />
        <input type="number" aria-label="Port" placeholder="Port" min={1} max={65535} step={1} value={port}
          onChange={e => setPort(e.target.value)} />
        <button type="submit" disabled={busy || !host.trim() || !port.trim()}>Add</button>
      </div>
      <div className="hint">A host name must be one of this machine's own (eg. its name on a VPN); listening on every address (0.0.0.0) isn't possible.</div>
    </form>
    {error && <div className="error">{error}</div>}
  </>;
}

/** A macro being added (index -1) or edited, as typed */
interface MacroForm {
  index: number;
  name: string;
  workspaceId: string;
  prompt: string;
}

/** The macros (the `macros` setting): named prompts that `hooivork run <name> [text]` starts a conversation with, in
    a workspace. A change applies right away */
function MacrosSettings() {
  const settings = useSettings();
  const [workspaces, setWorkspaces] = useState<Array<{ id: string; title: string }> | null>(null);
  const [form, setForm] = useState<MacroForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api.listWorkspaces().then(rows => setWorkspaces(rows.map(({ id, title }) => ({ id, title }))), (e: Error) => setError(e.message));
  }, []);

  const titleOf = (workspaceId: string) => workspaces?.find(w => w.id === workspaceId)?.title;

  async function save(macros: Macro[]) {
    setBusy(true);
    setError("");
    try {
      await saveSettings({ macros });
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!form)
      return;
    const macro: Macro = { name: form.name.trim(), workspaceId: form.workspaceId, prompt: form.prompt };
    const others = settings.macros.filter((_, index) => index !== form.index);
    const problem = getMacroError(macro, others);
    if (problem)
      return setError(problem);
    const macros = form.index < 0 ? [...settings.macros, macro] : settings.macros.map((m, index) => index === form.index ? macro : m);
    if (await save(macros))
      setForm(null);
  }

  async function remove(index: number) {
    const macro = settings.macros[index];
    if (await askConfirm(`Remove macro '${macro.name}'?`, "Remove"))
      await save(settings.macros.filter((_, i) => i !== index));
  }

  const edit = (index: number) => {
    const macro = settings.macros[index];
    setError("");
    setForm(macro ? { index, ...macro } : { index: -1, name: "", workspaceId: workspaces?.[0]?.id ?? "", prompt: "" });
  };

  return <>
    <div className="hint">A macro starts a new conversation in its workspace with its prompt, from a terminal: <code>hooivork run &lt;macro&gt; [text]</code>. In the prompt, <code>{"{{text}}"}</code> is replaced by the text you give it (empty if you give none); a macro whose prompt has no <code>{"{{text}}"}</code> doesn't take a text. <code>--title &lt;title&gt;</code> names the conversation, <code>--draft</code> only adds the prompt as a draft for a new conversation, and <code>--open</code> opens it in the browser.</div>
    <div className="field">
      <div className="field__label">Macros</div>
      {settings.macros.length ? (
        <table className="listeners">
          <tbody>
            {settings.macros.map((macro, index) => {
              const title = titleOf(macro.workspaceId);
              return (
                <tr key={macro.name}>
                  <td><code>{macro.name}</code></td>
                  <td>
                    {title !== undefined ? <span>{title}</span> : workspaces && <span className="error">The workspace no longer exists</span>}
                    <div className="hint" title={macro.prompt}>{macro.prompt.length > 100 ? `${macro.prompt.slice(0, 100)}…` : macro.prompt}</div>
                  </td>
                  <td>
                    <button type="button" disabled={busy} onClick={() => edit(index)}>Edit</button>{" "}
                    <button type="button" disabled={busy} onClick={() => void remove(index)}>Remove</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : <div className="hint">No macros yet.</div>}
      {!form && <div><button type="button" disabled={busy || !workspaces?.length} onClick={() => edit(-1)}>Add a macro…</button></div>}
    </div>
    {form && <form className="field" onSubmit={e => {
      e.preventDefault();
      void submit();
    }}>
      <div className="field__label">{form.index < 0 ? "Add a macro" : `Edit macro '${settings.macros[form.index]?.name}'`}</div>
      <label className="field">
        <span>Name</span>
        <input type="text" value={form.name} spellCheck={false} autoComplete="off" placeholder="eg. review" maxLength={maxMacroNameLength}
          onChange={e => setForm({ ...form, name: e.target.value })} />
      </label>
      <label className="field">
        <span>Workspace</span>
        <select value={form.workspaceId} onChange={e => setForm({ ...form, workspaceId: e.target.value })}>
          {!titleOf(form.workspaceId) && <option value={form.workspaceId}>(choose a workspace)</option>}
          {workspaces?.map(w => <option key={w.id} value={w.id}>{w.title}</option>)}
        </select>
      </label>
      <label className="field">
        <span>Prompt</span>
        <textarea rows={6} value={form.prompt} style={{ width: "100%" }} placeholder="eg. Review {{text}} and list what should change"
          onChange={e => setForm({ ...form, prompt: e.target.value })} />
      </label>
      <div className="hint">
        Run it with <code>hooivork run {form.name.trim() || "<name>"}{macroUsesText(form.prompt) ? " [text]" : ""}</code>.
      </div>
      <div>
        <button type="submit" className="primary" disabled={busy}>{form.index < 0 ? "Add" : "Save"}</button>{" "}
        <button type="button" disabled={busy} onClick={() => {
          setForm(null);
          setError("");
        }}>Cancel</button>
      </div>
    </form>}
    {error && <div className="error">{error}</div>}
  </>;
}

/** Enable and disable the plugins. An enabled plugin with settings gets a page of its own */
function PluginsSettings() {
  const plugins = usePlugins();
  const [error, setError] = useState("");

  function toggle(name: string, enabled: boolean) {
    setError("");
    updatePlugin({ name, enabled }).catch((e: Error) => setError(e.message));
  }

  return <>
    <div className="hint">Plugins add knowledge about the environment you work in. A change applies right away.</div>
    {plugins.map(p => (
      <fieldset key={p.name} className="field">
        <label className="checkbox">
          <input type="checkbox" checked={p.enabled} onChange={e => toggle(p.name, e.target.checked)} />
          <strong>{p.title}</strong>
        </label>
        <div className="hint">{p.description}</div>
        {p.enabled && p.error && <div className="error">Cannot load {p.title}: {p.error}</div>}
      </fieldset>
    ))}
    {error && <div className="error">{error}</div>}
  </>;
}

/** The settings of one plugin, described by the plugin itself (see server/plugins.ts). A field is saved when it
    loses the focus or on Enter */
function PluginSettings({ name }: { name: string }) {
  const plugin = usePlugins().find(p => p.name === name);
  const [error, setError] = useState("");
  if (!plugin)
    return null;

  function save(key: string, value: unknown) {
    const settings = { ...plugin!.settings };
    if (value === "" || (Array.isArray(value) && !value.length))
      delete settings[key];
    else
      settings[key] = value;
    if (JSON.stringify(settings) === JSON.stringify(plugin!.settings))
      return;
    setError("");
    updatePlugin({ name, settings }).catch((e: Error) => setError(e.message));
  }

  return <>
    {plugin.settingFields.map(field => {
      const stored = plugin.settings[field.key];
      if (field.type === "checkbox")
        return (
          <div key={field.key} className="field">
            <label className="checkbox">
              <input type="checkbox" checked={typeof stored === "boolean" ? stored : Boolean(field.default)} onChange={e => save(field.key, e.target.checked)} />
              {field.title}
            </label>
            {field.hint && <div className="hint">{field.hint}</div>}
          </div>
        );
      if (field.type === "yaml")
      if (field.type === "yaml") {
        const storedText = typeof stored === "string" ? stored : "";
        //keyed by the stored text: a change elsewhere (another browser) shows up
        return <YamlField key={`${field.key}\n${storedText}`} id={`plugin-${name}-${field.key}`} title={field.title} placeholder={field.placeholder} hint={field.hint}
          stored={storedText} onSave={text => save(field.key, text)} />;
      }
      const text = field.type === "command"
        ? (Array.isArray(stored) ? formatCommand(stored.map(String)) : "")
        : (typeof stored === "string" ? stored : "");
      const commit = (value: string) => save(field.key, field.type === "command" ? parseCommand(value) : value.trim());
      return (
        <div key={field.key} className="field">
          <label className="field__label" htmlFor={`plugin-${name}-${field.key}`}>{field.title}</label>
          {/* keyed by the stored value: a change elsewhere (another browser) shows up */}
          <input key={text} id={`plugin-${name}-${field.key}`} type="text" defaultValue={text} placeholder={field.placeholder}
            spellCheck={false} autoComplete="off"
            onBlur={e => commit(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter")
                commit(e.currentTarget.value);
            }} />
          {field.hint && <div className="hint">{field.hint}</div>}
        </div>
      );
    })}
    {plugin.settingsActions.map(action => <SettingsActionButton key={action.id} action={action} />)}
    {plugin.error && <div className="error">Cannot load {plugin.title} with these settings: {plugin.error}</div>}
    {error && <div className="error">{error}</div>}
  </>;
}

/** A field of several lines of YAML (a settings field of type "yaml"). Saved when it loses the focus, but only when it
    is valid: otherwise it warns, and keeps the text as it is for correcting it */
function YamlField({ id, title, placeholder, hint, stored, onSave }: {
  id: string; title: string; placeholder?: string; hint?: string;
  /** The stored text: the box shows it again when it changes elsewhere */
  stored: string;
  onSave: (text: string) => void;
}) {
  const [text, setText] = useState(stored);
  const [warning, setWarning] = useState("");

  function commit() {
    const parsed = parseSettingsYaml(text);
    if (parsed.error) {
      setWarning(`${parsed.error}. Not saved.`);
      return;
    }
    setWarning("");
    if (text.trim() !== stored.trim())
      onSave(text.trim());
  }

  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>{title}</label>
      <textarea id={id} rows={6} spellCheck={false} placeholder={placeholder} value={text} className="yaml-field"
        onChange={e => {
          setText(e.target.value);
          setWarning("");
        }}
        onBlur={commit} />
      {warning && <div className="error">{warning}</div>}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

type About = Awaited<ReturnType<typeof api.getAbout>>;

/** About Hooivork: its version and data folder, and restarting its backend */
function AboutPage() {
  const [about, setAbout] = useState<About | null>(null);
  const [restart, setRestart] = useState<{ state: "restarting" | "done" | "failed"; message: string } | null>(null);
  const [error, setError] = useState("");
  const impact = useRestartImpact();

  useEffect(() => {
    api.getAbout().then(setAbout, (e: Error) => setError(e.message));
  }, []);

  async function restartBackend() {
    if (!about || !await askToRestart())
      return;
    setRestart({ state: "restarting", message: "Restarting the backend…" });
    try {
      await api.restartBackend();
    } catch (e) {
      setRestart({ state: "failed", message: (e as Error).message });
      return;
    }
    const now = await waitForNewBackend(about.startedAt);
    if (now) {
      setAbout(now);
      setRestart({ state: "done", message: "The backend has restarted." });
      return;
    }
    setRestart({ state: "failed", message: "The backend didn't come back within a minute. Look at the output of the terminal it runs in." });
  }

  if (error)
    return <div className="error">{error}</div>;
  if (!about)
    return <div className="hint">Loading…</div>;
  return <>
    <dl className="about">
      <dt>Version</dt><dd>{about.version}</dd>
      <dt>Node.js</dt><dd>{about.nodeVersion}</dd>
      <dt>Data folder</dt><dd><code>{about.dataDir}</code></dd>
      <dt>Backend started</dt><dd>{new Date(about.startedAt).toLocaleString()}</dd>
    </dl>
    <div className="field">
      <div><button type="button" disabled={!about.canRestart || restart?.state === "restarting"} onClick={() => void restartBackend()}>
        {restart?.state === "restarting" ? "Restarting…" : "Restart backend"}
      </button></div>
      <div className="hint">{about.canRestart
        ? "Starts Hooivork's backend again, eg. to load a new version. Running Claude turns are cut off; nothing on disk is lost."
        : "The backend wasn't started by Hooivork's launcher (npm run dev, npm start or hooivork), so it can't restart itself. Restart it by hand."}</div>
      {about.canRestart && impact && restart?.state !== "restarting" && <div className="hint">{describeRestartImpact(impact)}</div>}
      {restart && restart.state !== "restarting" && <div className={restart.state === "failed" ? "error" : "hint"}>{restart.message}</div>}
    </div>
  </>;
}

/** A button a plugin puts on its settings page (a settings action), with what came of the last click */
function SettingsActionButton({ action }: { action: PluginInfo["settingsActions"][number] }) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ message: string; failed: boolean } | null>(null);

  async function run() {
    setRunning(true);
    setResult(null);
    try {
      setResult({ message: (await api.runSettingsAction({ actionId: action.id })).message, failed: false });
    } catch (e) {
      setResult({ message: (e as Error).message, failed: true });
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="field">
      <div><button type="button" disabled={running} onClick={() => void run()}>{running ? `${action.title}…` : action.title}</button></div>
      {action.hint && <div className="hint">{action.hint}</div>}
      {result && <div className={result.failed ? "error" : "hint"}>{result.message}</div>}
    </div>
  );
}

/** How to send a message, for the message box's placeholder */
export function describeSendKey(sendKey: Settings["sendKey"]) {
  return sendKey === "enter" ? "Enter to send" : `${isMac ? "⌘Enter" : "Ctrl+Enter"} to send`;
}

/** Whether this key press in a message box sends the message */
export function isSendKey(sendKey: Settings["sendKey"], e: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; nativeEvent: KeyboardEvent }) {
  if (e.key !== "Enter" || e.nativeEvent.isComposing) //Enter also confirms a word in an input method (eg. Japanese)
    return false;
  if (sendKey === "enter")
    return !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey;
  return e.metaKey || e.ctrlKey;
}
