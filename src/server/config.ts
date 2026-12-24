/* Where Hooivork keeps its data, and its configuration file.

   ~/.hooivork/                       (or $HOOIVORK_HOME)
     config.yml                       settings, see Config
     settings.yml                     the settings changed in the UI, see settings.ts
     plugins.yml                      the enabled plugins and their settings, see plugins.ts
     workspaces.yml                   the workspaces and their folders, see state.ts
     token                            the access token, see auth.ts
     inbox.yml                        the messages between conversations, see inbox.ts
     inbox/<message id>/              the files attached to such a message, see inbox.ts
     workspaces/<workspace id>/            everything else of one workspace
       conversations.yml              its conversations, see state.ts
       todos.yml                      its todo list, see state.ts
       conversations/<conversation id>.html   the readable log of one Claude conversation, see chatlog.ts
       conversations/<conversation id>.files/ the files handed over with it (from its draft), see drafts.ts
       drafts.json                    the unsent texts in the message box, see drafts.ts
       drafts/<draft id>/             the files attached to a draft for a new conversation, see drafts.ts */

import { existsSync } from "node:fs";
import { mkdir, readFile, rename } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as YAML from "yaml";

export interface Config {
  /** Port the application listens on */
  port: number;
  /** Address to listen on. Anything but a loopback address exposes shells as your user to the network */
  host: string;
  /** The plugins to load, by name, with their settings. Only used until plugins.yml exists. See doc/plugins.md */
  plugins: Record<string, Record<string, unknown>>;
}

export const defaultPort = 7775;

let baseUrl = `http://127.0.0.1:${defaultPort}/`;

/** The URL the backend is reached at, as printed at startup without the token, eg. "http://127.0.0.1:7775/". Links
    to conversations for Claude are made with it (see shared/links.ts) */
export function getBaseUrl() {
  return baseUrl;
}

/** Set by main.ts once the host and port are known */
export function setBaseUrl(host: string, port: number) {
  baseUrl = `http://${host.includes(":") ? `[${host}]` : host}:${port}/`;
}

let ownHosts: () => string[] = () => [];

/** The Host headers Hooivork answers to (eg. "127.0.0.1:7775", also those of the extra listeners): show_page never
    shows a page of Hooivork itself */
export function getOwnHosts() {
  return ownHosts();
}

/** Set by main.ts: where getOwnHosts gets them (Auth.getHosts) */
export function setOwnHostsSource(source: () => string[]) {
  ownHosts = source;
}

export const homeDir = path.resolve(process.env.HOOIVORK_HOME || path.join(os.homedir(), ".hooivork"));

export const paths = {
  config: path.join(homeDir, "config.yml"),
  settings: path.join(homeDir, "settings.yml"),
  plugins: path.join(homeDir, "plugins.yml"),
  models: path.join(homeDir, "models.json"),
  workspacesFile: path.join(homeDir, "workspaces.yml"),
  token: path.join(homeDir, "token"),
  devices: path.join(homeDir, "devices.yml"),
  workspacesDir: path.join(homeDir, "workspaces"),
  inbox: path.join(homeDir, "inbox.yml"),
  inboxDir: path.join(homeDir, "inbox")
};

const workspaceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const conversationIdPattern = /^[a-z0-9]{1,64}$/;

/* Ids become folder names and also arrive from the browser, so they are checked wherever they turn into a path */

export function isValidWorkspaceId(id: unknown): id is string {
  return typeof id === "string" && workspaceIdPattern.test(id);
}

export function isValidConversationId(id: unknown): id is string {
  return typeof id === "string" && conversationIdPattern.test(id);
}

/** The id of a draft for a new conversation: "new-" and 12 hex digits. Never a conversation id (those have no "-") */
const newDraftIdPattern = /^new-[0-9a-f]{12}$/;

export function isValidNewDraftId(id: unknown): id is string {
  return typeof id === "string" && newDraftIdPattern.test(id);
}

/** The folder for the big things of a workspace */
export function getWorkspaceDir(workspaceId: string) {
  if (!isValidWorkspaceId(workspaceId))
    throw new Error(`Invalid workspace id '${workspaceId}'`);
  return path.join(paths.workspacesDir, workspaceId);
}

/** The readable log of a Claude conversation, see chatlog.ts */
export function getConversationLogPath(workspaceId: string, convId: string) {
  if (!isValidConversationId(convId))
    throw new Error(`Invalid conversation id '${convId}'`);
  return path.join(getWorkspaceDir(workspaceId), "conversations", `${convId}.html`);
}

/** The files handed over with a conversation: those sent along with its messages (see promptfiles.ts), and those
    that came with the draft it was started from (see drafts.ts) */
export function getConversationFilesDir(workspaceId: string, convId: string) {
  if (!isValidConversationId(convId))
    throw new Error(`Invalid conversation id '${convId}'`);
  return path.join(getWorkspaceDir(workspaceId), "conversations", `${convId}.files`);
}

/** The profile of a conversation's browser (cookies, storage, cache), see browser.ts */
export function getConversationBrowserDir(workspaceId: string, convId: string) {
  if (!isValidConversationId(convId))
    throw new Error(`Invalid conversation id '${convId}'`);
  return path.join(getWorkspaceDir(workspaceId), "conversations", `${convId}.browser`);
}

/** The history of the checks of a conversation's blockers, a folder per blocker (see blockers.ts) */
export function getBlockersDir(workspaceId: string, convId: string) {
  if (!isValidConversationId(convId))
    throw new Error(`Invalid conversation id '${convId}'`);
  return path.join(getWorkspaceDir(workspaceId), "conversations", `${convId}.blockers`);
}

const blockerIdPattern = /^[0-9a-f]{12}$/;

export function isValidBlockerId(id: unknown): id is string {
  return typeof id === "string" && blockerIdPattern.test(id);
}

/** The history of the checks of one blocker: a file per check */
export function getBlockerDir(workspaceId: string, convId: string, blockerId: string) {
  if (!isValidBlockerId(blockerId))
    throw new Error(`Invalid blocker id '${blockerId}'`);
  return path.join(getBlockersDir(workspaceId, convId), blockerId);
}

/** The files attached to a draft for a new conversation, see drafts.ts */
export function getDraftFilesDir(workspaceId: string, draftId: string) {
  if (!isValidNewDraftId(draftId))
    throw new Error(`Invalid draft id '${draftId}'`);
  return path.join(getWorkspaceDir(workspaceId), "drafts", draftId);
}

const inboxMessageIdPattern = /^[0-9a-f]{12}$/;

export function isValidInboxMessageId(id: unknown): id is string {
  return typeof id === "string" && inboxMessageIdPattern.test(id);
}

/** The files attached to a message from another conversation, see inbox.ts */
export function getInboxFilesDir(messageId: string) {
  if (!isValidInboxMessageId(messageId))
    throw new Error(`Invalid message id '${messageId}'`);
  return path.join(paths.inboxDir, messageId);
}

/** The drafts of a workspace's messages, see drafts.ts */
export function getDraftsPath(workspaceId: string) {
  return path.join(getWorkspaceDir(workspaceId), "drafts.json");
}

/** Where the data was kept before Hooivork was renamed from UniCoder */
export const legacyHomeDir = path.join(os.homedir(), ".unicoder");

/** Move the data of UniCoder (Hooivork's old name) to its new place, if that doesn't exist yet. Returns whether it
    moved anything */
export async function migrateLegacyHomeDir(from: string, to: string) {
  if (existsSync(to) || !existsSync(from))
    return false;
  await rename(from, to);
  return true;
}

/** Rename what used to be called after tasks (tasks.yml, its backup and tasks/) to their names after workspaces, in
    the data folder `home`. Each one only when its new name doesn't exist yet. Returns what was renamed */
export async function renameOldTaskFiles(home: string) {
  const renamed: string[] = [];
  for (const [from, to] of [["tasks.yml", "workspaces.yml"], ["tasks.yml.pre-merge", "workspaces.yml.pre-merge"], ["tasks", "workspaces"]]) {
    if (existsSync(path.join(home, from)) && !existsSync(path.join(home, to))) {
      await rename(path.join(home, from), path.join(home, to));
      renamed.push(from);
    }
  }
  return renamed;
}

export async function ensureHomeDir() {
  //Only for the default place: with HOOIVORK_HOME you chose the folder yourself
  if (!process.env.HOOIVORK_HOME && await migrateLegacyHomeDir(legacyHomeDir, homeDir))
    console.log(`Moved ${legacyHomeDir} to ${homeDir} (Hooivork was called UniCoder before)`);
  for (const from of await renameOldTaskFiles(homeDir))
    console.log(`Renamed ${path.join(homeDir, from)} (now named after workspaces)`);
  await mkdir(paths.workspacesDir, { recursive: true, mode: 0o700 });
}

export async function loadConfig(): Promise<Config> {
  let parsed: Partial<Config> = {};
  try {
    parsed = (YAML.parse(await readFile(paths.config, "utf8")) ?? {}) as Partial<Config>;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error(`Cannot read ${paths.config}: ${(e as Error).message}`);
  }
  return {
    port: Number(parsed.port) || defaultPort,
    host: parsed.host || "127.0.0.1",
    plugins: parsed.plugins ?? {}
  };
}

/** Replace a leading ~ by the home directory */
export function expandHome(folder: string) {
  return folder.replace(/^~(?=\/|$)/, os.homedir());
}
