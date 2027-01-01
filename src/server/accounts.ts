/* Claude accounts (see "Accounts" in doc/settings.md): Claude Code configuration folders (CLAUDE_CONFIG_DIR), each with
   its own login, settings, skills, plugins, MCP servers and transcripts. The default account is the folder Hooivork was
   started with; the others are in the settings (`accounts`). A workspace chooses one (Workspace.account); a conversation
   keeps the folder it started in (Conversation.claudeConfigDir), as its transcript is there.

   The SDK's functions that read transcripts (getSessionMessages and the like) take no configuration folder: they read
   process.env.CLAUDE_CONFIG_DIR. So they're only called through the functions below, which set it for the account
   while they run (inConfigDir). */

import { forkSession as sdkForkSession, getSessionInfo as sdkGetSessionInfo, getSessionMessages as sdkGetSessionMessages, getSubagentMessages as sdkGetSubagentMessages, listSubagents as sdkListSubagents, type SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import path from "node:path";
import { defaultAccountId, defaultAccountTitle, type ClaudeAccount, type Settings } from "../shared/settings.ts";
import { getDefaultConfigDir, startupConfigDir } from "./claude.ts";
import { expandHome } from "./config.ts";
import { readSettings } from "./settings.ts";

/** An account's configuration folder as an absolute path */
export function resolveConfigDir(configDir: string) {
  return path.resolve(expandHome(configDir));
}

/** The configuration folder to give Claude Code for an account: undefined for the default account (Claude Code then
    uses the folder Hooivork was started with). Throws for an account that doesn't exist (anymore) */
export function getAccountConfigDir(settings: Settings, accountId: string | undefined): string | undefined {
  if (!accountId)
    return undefined;
  const account = settings.accounts.find(a => a.id === accountId);
  if (!account)
    throw new Error("The Claude account of this workspace no longer exists. Choose another one in the workspace's properties");
  const dir = resolveConfigDir(account.configDir);
  return dir === getDefaultConfigDir() ? undefined : dir;
}

/** The configuration folder of a workspace's account, see getAccountConfigDir */
export async function getWorkspaceConfigDir(workspace: { account?: string }): Promise<string | undefined> {
  return workspace.account ? getAccountConfigDir(await readSettings(), workspace.account) : undefined;
}

/** The account whose configuration folder is `configDir` (undefined: the default account's). Null if no account has
    it (anymore) */
export function findAccountOfConfigDir(settings: Settings, configDir: string | undefined): ClaudeAccount | null {
  if (!configDir || configDir === getDefaultConfigDir())
    return { id: defaultAccountId, title: defaultAccountTitle, configDir: getDefaultConfigDir() };
  return settings.accounts.find(account => resolveConfigDir(account.configDir) === configDir) ?? null;
}

/* inConfigDir: callers that want the same folder run together, one that wants another folder waits until they're
   done. Waiting callers are served in order, together with the others that want the same folder */
let activeDir: string | undefined;
let holders = 0;
const waiting: Array<{ dir: string | undefined; resume: () => void }> = [];

function setProcessConfigDir(dir: string | undefined) {
  if (dir === undefined)
    delete process.env.CLAUDE_CONFIG_DIR;
  else
    process.env.CLAUDE_CONFIG_DIR = dir;
}

/** Run `fn` with process.env.CLAUDE_CONFIG_DIR set to `configDir` (undefined: the default account's), for the SDK's
    functions that read transcripts */
export async function inConfigDir<T>(configDir: string | undefined, fn: () => Promise<T>): Promise<T> {
  const dir = configDir ?? startupConfigDir;
  if (holders === 0 && !waiting.length) {
    activeDir = dir;
    setProcessConfigDir(dir);
    holders = 1;
  } else if (holders > 0 && activeDir === dir && !waiting.length)
    ++holders;
  else
    await new Promise<void>(resume => waiting.push({ dir, resume })); //the one who lets us in counts us as a holder
  try {
    return await fn();
  } finally {
    if (--holders === 0)
      admitNext();
  }
}

/** Let in the first waiting caller and all others that wait for the same folder */
function admitNext() {
  const next = waiting[0];
  if (!next) {
    setProcessConfigDir(startupConfigDir);
    return;
  }
  activeDir = next.dir;
  setProcessConfigDir(next.dir);
  for (let idx = 0; idx < waiting.length;)
    if (waiting[idx].dir === next.dir) {
      ++holders;
      waiting.splice(idx, 1)[0].resume();
    } else
      ++idx;
}

/* The SDK's functions that read (or copy) transcripts, for the account with configuration folder `configDir`
   (undefined: the default account) */

export function getSessionMessages(sessionId: string, options: { dir: string }, configDir: string | undefined) {
  return inConfigDir(configDir, () => sdkGetSessionMessages(sessionId, options));
}

/** The messages getSessionMessages gives for a transcript with these entries (the parsed lines of its file). It reads
    no files, so it needs no configuration folder */
export function getMessagesOfEntries(sessionId: string, entries: SessionStoreEntry[]) {
  return sdkGetSessionMessages(sessionId, { sessionStore: { append: async () => {}, load: async () => entries } });
}

export function getSessionInfo(sessionId: string, options: { dir: string }, configDir: string | undefined) {
  return inConfigDir(configDir, () => sdkGetSessionInfo(sessionId, options));
}

export function forkSession(sessionId: string, options: Parameters<typeof sdkForkSession>[1], configDir: string | undefined) {
  return inConfigDir(configDir, () => sdkForkSession(sessionId, options));
}

export function listSubagents(sessionId: string, options: { dir: string }, configDir: string | undefined) {
  return inConfigDir(configDir, () => sdkListSubagents(sessionId, options));
}

export function getSubagentMessages(sessionId: string, agentId: string, options: { dir: string }, configDir: string | undefined) {
  return inConfigDir(configDir, () => sdkGetSubagentMessages(sessionId, agentId, options));
}
