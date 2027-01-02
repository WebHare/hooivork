/* The global settings, used by the backend (server/settings.ts, which stores them) and the UI. See doc/settings.md */

import { models, permissionModes } from "./conversations.ts";
import type { Macro } from "./macros.ts";

export interface Settings {
  /** Which key sends the message in the message box. "mod-enter": ⌘Enter (Ctrl+Enter), Enter adds a new line.
      "enter": Enter, Shift+Enter adds a new line */
  sendKey: "mod-enter" | "enter";
  /** Whether runs of consecutive tool calls in a chat are shown as one line that you can expand */
  collapseToolCalls: boolean;
  /** Whether conversations ask for a summary of Claude's thinking and the chat shows it. See doc/settings.md */
  showThinking: boolean;
  /** Whether the message box suggests the next prompt (Claude Code's prompt suggestions). See doc/settings.md */
  promptSuggestions: boolean;
  /** Whether Claude may keep a task list of its own work in a conversation (Claude Code's TaskCreate and TaskUpdate
      tools), shown above the message box. See doc/settings.md */
  claudeTasks: boolean;
  /** How many times a blocker is checked before it stops (since it was accepted or last resumed). Also how many
      checks of a blocker keep their full history */
  blockerMaxChecks: number;
  /** The longest time between two checks of a blocker, in minutes: the backoff stops growing there */
  blockerMaxInterval: number;
  /** The model that checks blockers */
  blockerModel: "haiku" | "sonnet" | "opus";
  /** The MCP tools (mcp__<server>__<tool>) a blocker check may use, next to the built-in tools that only read. See
      "Checking" under Blockers in doc/conversations.md */
  blockerTools: string[];
  /** The editor that Open in editor opens a file in: the id of an editor a plugin adds ("<plugin>:<id>", see
      shared/editors.ts). Empty, or an editor that isn't available: the first one that is */
  editor: string;
  /** The permission mode new conversations start with: "last" (lastUsed) the one last chosen for a new conversation
      in this browser, "" Claude Code's default, or one of permissionModes */
  newConversationPermissionMode: string;
  /** The model new conversations start with: "last" (lastUsed) the one last chosen for a new conversation in this
      browser, "" Claude Code's default, or one of models */
  newConversationModel: string;
  /** Extra addresses the backend listens on, next to the one in config.yml. See "Remote access" in doc/settings.md */
  listeners: Listener[];
  /** Keep this computer from going to sleep by itself while devices are paired (server/keepawake.ts). See "Remote
      access" in doc/settings.md */
  keepAwake: boolean;
  /** Named prompts that `hooivork run <name>` starts a conversation with. See "Macros" in doc/settings.md */
  macros: Macro[];
  /** Claude accounts next to the default one (the Claude Code configuration folder Hooivork itself was started with).
      A workspace chooses one of them. See "Accounts" in doc/settings.md */
  accounts: ClaudeAccount[];
}

/** A Claude account: a Claude Code configuration folder (CLAUDE_CONFIG_DIR) with its own login, settings, skills,
    plugins, MCP servers and transcripts */
export interface ClaudeAccount {
  /** Random hex (see accountIdPattern). The default account, which isn't stored, has id "" */
  id: string;
  title: string;
  /** The configuration folder: an absolute path, or one starting with "~/" */
  configDir: string;
}

/** An extra address to listen on: a host name or IP address (IPv6 without brackets), and a port */
export interface Listener {
  host: string;
  port: number;
}

export const defaultSettings: Settings = {
  sendKey: "mod-enter",
  collapseToolCalls: true,
  showThinking: true,
  promptSuggestions: true,
  claudeTasks: false,
  blockerMaxChecks: 50,
  blockerMaxInterval: 240,
  blockerModel: "haiku",
  blockerTools: [],
  editor: "",
  newConversationPermissionMode: "last",
  newConversationModel: "last",
  listeners: [],
  keepAwake: true,
  macros: [],
  accounts: []
};

export const sendKeys: ReadonlyArray<Settings["sendKey"]> = ["mod-enter", "enter"];

export const blockerModels: ReadonlyArray<readonly [Settings["blockerModel"], string]> = [["haiku", "Haiku"], ["sonnet", "Sonnet"], ["opus", "Opus"]];

/** The value of newConversationPermissionMode and newConversationModel that uses the last choice */
export const lastUsed = "last";

export function isNewConversationPermissionMode(value: unknown): value is string {
  return typeof value === "string" && (value === lastUsed || value === "" || permissionModes.includes(value));
}

export function isNewConversationModel(value: unknown): value is string {
  return typeof value === "string" && (value === lastUsed || value === "" || models.some(([model]) => model === value));
}

/** The form of an MCP tool's name, as Claude Code gives it */
export const mcpToolNamePattern = /^mcp__[A-Za-z0-9_.-]+__[A-Za-z0-9_.-]+$/;

/** An MCP tool's name split into its server and tool. Server names don't contain "__" */
export function splitMcpToolName(name: string): { server: string; tool: string } {
  const rest = name.slice("mcp__".length);
  const at = rest.indexOf("__");
  return { server: rest.slice(0, at), tool: rest.slice(at + 2) };
}

/** The form of an editor's id, "<plugin>:<id>" */
export const editorIdPattern = /^[a-z0-9_-]+:[a-z0-9_-]+$/i;

/** The ranges of the number settings: [minimum, maximum] */
export const blockerMaxChecksRange = [1, 1000] as const;
export const blockerMaxIntervalRange = [5, 7 * 24 * 60] as const;

/** The shortest time between two checks of a blocker, in minutes */
export const blockerMinInterval = 5;

const hostnamePattern = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const ipv6Pattern = /^[0-9a-f:.]+$/;

/** A listener's host as it is stored: lower case, an IPv6 address without brackets */
export function normalizeListenerHost(host: string) {
  return host.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1");
}

/** Why this listener can't be stored, or "" if it can. Its host must be normalized (normalizeListenerHost) */
export function getListenerError(listener: Listener): string {
  const { host, port } = listener;
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    return "The port must be a number from 1 to 65535";
  if (typeof host !== "string" || !host)
    return "Enter a host name or IP address";
  if (host.includes(":") ? !ipv6Pattern.test(host) : !hostnamePattern.test(host))
    return `'${host}' isn't a host name or IP address`;
  /* Hooivork only accepts requests whose Host header is one of its addresses, and a browser never sends the
     wildcard address there: requests to such a listener would all be refused */
  if (/^0+(\.0+){3}$/.test(host) || /^[0:]+$/.test(host))
    return "Listening on every address isn't possible: requests must name the address. Enter a specific host name or IP address";
  return "";
}

/** An address of this machine that Hooivork could listen on, as the Remote access settings offer it */
export interface NetworkAddress {
  /** An IPv4 address, and the network interface it is on (eg. "en0", "utun4") */
  address: string;
  interface: string;
  /** The interface looks like a VPN's (eg. Tailscale, WireGuard, ZeroTier): its traffic is encrypted by the VPN */
  vpn: boolean;
}

/** The Host header (also an Origin's host) that a browser sends for this listener */
export function getListenerHostHeader({ host, port }: Listener) {
  return `${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** The id of the default account: the Claude Code configuration folder Hooivork was started with */
export const defaultAccountId = "";

/** The title of the default account */
export const defaultAccountTitle = "Default";

/** The form of a stored account's id */
export const accountIdPattern = /^[0-9a-f]{8,32}$/;

/** Longest title of an account */
export const maxAccountTitleLength = 60;

/** Why this account can't be stored, or "" if it can. Doesn't check whether its folder or id is used twice */
export function getAccountError(account: ClaudeAccount): string {
  if (typeof account?.id !== "string" || !accountIdPattern.test(account.id))
    return "Invalid account id";
  if (typeof account.title !== "string" || !account.title.trim())
    return "An account needs a title";
  if (account.title !== account.title.trim() || account.title.length > maxAccountTitleLength || /[\x00-\x1f]/.test(account.title))
    return `The title of an account must be at most ${maxAccountTitleLength} characters, without spaces around it`;
  if (typeof account.configDir !== "string" || !account.configDir)
    return "An account needs a configuration folder";
  if (!(account.configDir.startsWith("/") || account.configDir.startsWith("~/")) || /[\x00-\x1f]/.test(account.configDir))
    return "The configuration folder must be an absolute path, or start with ~/";
  return "";
}
