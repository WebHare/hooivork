/* Hooivork state: ~/.hooivork/workspaces.yml lists the workspaces with their folders. Each
   workspace's conversations are in its own folder (workspaces/<workspace id>/conversations.yml), as is anything big
   (the readable logs of conversations). Claude keeps its transcripts itself in the projects folder of its configuration
   folder (~/.claude/projects, see accounts.ts). The backend keeps the state in memory and only writes the files that
   changed, see readState and updateState */

import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { constants, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import * as path from "node:path";
import * as YAML from "yaml";
import { expandHome, getWorkspaceDir, isValidWorkspaceId, paths } from "./config.ts";
import { getWorkFolderType } from "./plugins.ts";
import type { SummaryResume } from "./summaryresume.ts";

/** A folder of a workspace. `type` is "folder" (value: its path) or a type added by a plugin, see plugins.ts */
export interface WorkFolder {
  type: string;
  value: string;
}

export interface Conversation {
  /** Our own id for the conversation (known before Claude assigns a session id) */
  id: string;
  /** Claude session id (used for resuming). Empty until the first turn starts */
  sessionId: string;
  /** For a Claude conversation: Claude's title for its session, unless you gave it a name (`nameSetByUser`) */
  name: string;
  /** You gave the conversation its name (when starting it, or in its settings): it doesn't follow Claude's title */
  nameSetByUser?: boolean;
  /** The first prompt */
  prompt: string;
  /** ISO date */
  started: string;
  /** When the last message was exchanged (ISO date): you sent one, or a turn ended. Not set for conversations from before this was stored: then `started` counts */
  lastMessage?: string;
  /** The folder the conversation was started in (the workspace's working folder at that time) */
  startFolder: string;
  /** The working folder of the conversation's Claude session, as reported by Claude when the session started. Claude
      keeps the transcript under it, and every turn is started in it. Not updated when Claude cd's elsewhere */
  cwd: string;
  /** For a Claude conversation of another account than the default one: the configuration folder of that account when
      the conversation started (absolute, see accounts.ts). Its transcript is there, so the conversation stays with
      it, also when its workspace switches to another account or moves */
  claudeConfigDir?: string;
  permissionMode?: string;
  model?: string;
  /** The context window of the conversation's model in tokens, as Claude Code reported it at the end of the last
      turn (see contextstats.ts). Not set before that */
  contextWindow?: number;
  /** A turn ended while nobody was looking at the conversation (see unread.ts) */
  unread?: boolean;
  /** Claude's last turn ended waiting for the user: what it wants, in a few words (see turnoutcome.ts). Cleared
      when the next turn starts */
  question?: string;
  /** What a turn was doing, as last stored by the ConversationRunner: running ("working"), waiting for an answer to
      a question or permission request ("input"), or failed ("error"). Cleared when a turn ends normally or is
      stopped. Set while no turn runs in this backend means the turn was cut off (a restart): status Resume */
  turnState?: TurnState;
  /** You chose Ignore when Hooivork asked whether to resume the turns that were cut off: it doesn't ask again for
      this one. Cleared when the next turn starts */
  resumeIgnored?: boolean;
  /** You dismissed what the conversation wanted from you (a question, a request, or a turn to resume). Cleared
      when the next turn starts */
  dismissed?: boolean;
  /** When you (or Claude, asked by you) archived the conversation (ISO date). It is then read-only and hidden from
      the list unless archived ones are shown. Only a conversation that is Done or Dismissed can be archived */
  archived?: string;
  /** Its place in the list when you put the list in an order of your own (see order.ts). Not set: its own order */
  position?: number;
  /** What the conversation waits for (see blockers.ts), in the order they were added. Also the ones that are over
      (`handled`), for their history */
  blockers?: Blocker[];
  /** The steps Claude left for you ("Left for you", see leftforuser.ts), in the order they were added. Also the ones
      you marked done or ignored, so Claude can be told what is done and doesn't add them again */
  leftForUser?: LeftItem[];
  /** The git checkouts Claude listed for the conversation, in the order they were listed (see worklocations.ts) */
  workLocations?: WorkLocation[];
  /** Each time the conversation went on in a new Claude session after a summary (/resume-after-summary, see
      summaryresume.ts), oldest first. `sessionId` is the session that started from the last one */
  summaryResumes?: SummaryResume[];
}

export type TurnState = "working" | "input" | "error";

/** proposed: Claude proposed it, you haven't accepted it yet: it isn't checked. active: checked on its schedule.
    resolved: a check found it resolved (or its time came). stopped: it reached the maximum number of checks */
export type BlockerState = "proposed" | "active" | "resolved" | "stopped";

/** What a check found. resolved: the blocker is gone. blocked: not yet. unknown: the check couldn't find out.
    error: the check failed (eg. it timed out) */
export type CheckOutcome = "resolved" | "blocked" | "unknown" | "error";

export interface BlockerTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

/** Something a conversation waits for, checked by Hooivork on a schedule without the conversation's context. See
    blockers.ts and "Blockers" in doc/conversations.md */
export interface Blocker {
  /** 12 hex digits, also the name of its folder with the history of its checks */
  id: string;
  /** A few words, shown in the status, eg. "wait for #3298" */
  summary: string;
  /** check: a check finds out whether it's resolved. time: it's resolved when its time (`nextCheck`) comes */
  kind: "check" | "time";
  /** For a check: the self-contained instructions for the check. "" for a time blocker */
  checkPrompt: string;
  state: BlockerState;
  /** ISO dates */
  created: string;
  /** When the next scheduled check runs (a time blocker: when it's resolved) */
  nextCheck: string;
  /** Minutes until the check after the next one. Doubles after each scheduled check that finds it still blocked, up
      to maxInterval */
  interval: number;
  /** The interval it started with: resuming a stopped blocker starts from this again */
  firstInterval: number;
  /** Minutes. Never more than the setting blockerMaxInterval */
  maxInterval: number;
  /** All checks that ran, and those since it was accepted or last resumed (it stops at the setting blockerMaxChecks) */
  checks: number;
  checksSinceStart: number;
  /** The tokens and cost of all its checks together */
  tokens: BlockerTokens;
  costUsd: number;
  lastCheck?: string;
  lastOutcome?: CheckOutcome;
  /** What the last check found, in a few sentences */
  lastFinding?: string;
  /** When it was resolved or stopped */
  ended?: string;
  /** When you handled a resolved or stopped blocker: you continued the conversation or dismissed it. It's then only
      kept for its history */
  handled?: string;
}

/** A step only you can do, that Claude left for you when it finished. See leftforuser.ts and "Left for you" in
    doc/conversations.md */
export interface LeftItem {
  /** 12 hex digits */
  id: string;
  /** One line */
  text: string;
  /** When Claude added it (ISO date) */
  added: string;
  /** What you did with it: you did it, or you won't do it. Not set: it is open */
  outcome?: "done" | "ignored";
  /** When you did that (ISO date) */
  handled?: string;
  /** What Claude was last told you did with it, in a note with one of your messages. Not set: nothing, to Claude it
      is open. "unknown": the message with the note was taken back before Claude read it, so it is told again. Claude
      gets a note while this differs from `outcome`, but never about a step you ignored */
  told?: "done" | "unknown";
}

/** A git checkout that Claude made for a conversation's work, eg. a git worktree (see worklocations.ts) */
export interface WorkLocation {
  /** The checkout's top folder, absolute */
  path: string;
  /** The branch checked out, "" when detached */
  branch: string;
  /** When it was listed (ISO date) */
  added: string;
}

/** A workspace in the UI: a title, the folders it works in, and its conversations */
export interface Workspace {
  /** A random UUID, also the name of the workspace's folder in ~/.hooivork/workspaces/ */
  id: string;
  title: string;
  /** When the workspace was created (ISO date) */
  started: string;
  /** When the workspace or one of its conversations was last changed through Hooivork (ISO date) */
  updated: string;
  /** Where the workspace works, like the folders of a VS Code workspace. Claude starts in the first (primary)
      folder; Claude also gets the others as additional directories. Should have at least one */
  folders: WorkFolder[];
  /** The id of the Claude account (see accounts.ts) its new conversations run with. Not set: the default account */
  account?: string;
  conversations: Conversation[];
  /** When you archived the workspace (ISO date). It is then read-only, along with everything in it, and hidden from
      the list unless archived workspaces are shown. See archiveWorkspace in api.ts */
  archived?: string;
  /** Its place in the list when you put the list in an order of your own (see order.ts). Not set: its own order */
  position?: number;
}

export interface HooivorkState {
  workspaces: Workspace[];
}

/** What workspaces.yml looked like before it was split up: the tasks with their conversations, under
    `tasks`. Even older versions had shared `workspaces` (only their ids and folders matter), and tasks with a
    `workspace` or a single `workFolder` instead of folders of their own */
interface OldState {
  workspaces?: Array<{ id: string; folders?: WorkFolder[] }>;
  /** `pr`: the URL of a linked pull request, which workspaces no longer have. `workLocations`: now kept per conversation,
      the ones a workspace had are dropped. `todos`: workspaces had a todo list until January 2027, dropped too */
  tasks?: Array<Partial<Workspace> & { workspace?: string; workFolder?: WorkFolder; pr?: string; workLocations?: WorkLocation[]; todos?: unknown }>;
}

/** What workspaces.yml holds now: the workspaces without their conversations, which are in the workspace's folder
    (see WorkspaceParts). A workspace whose id isn't valid (it can't have a folder) keeps them in here */
interface StoredState {
  workspaces?: Array<Partial<Workspace>>;
}

/** The parts of a workspace kept in files of their own in the workspace's folder, so workspaces.yml stays small and an update
    only rewrites what changed */
const workspaceParts = {
  conversations: "conversations.yml"
} as const;
type WorkspacePart = keyof typeof workspaceParts;

function getWorkspacePartPath(workspaceId: string, part: WorkspacePart) {
  return path.join(getWorkspaceDir(workspaceId), workspaceParts[part]);
}

/** The state as last read or written, see readState */
interface LoadedState {
  state: HooivorkState;
  /** What identifies the version of workspaces.yml it was read from: another one means someone else wrote it */
  version: string;
  /** The JSON of what each file holds, by path, as read or written: a file is only written when that changes. A
      file that wasn't read (it's still in workspaces.yml) has none */
  written: Map<string, string>;
  /** Copy workspaces.yml to a file with this suffix before it is first written (it is in an older format), or "" */
  backup: string;
}

let loaded: { version: string; promise: Promise<LoadedState> } | null = null;

/** Emits "changed" after the state file was written */
export const stateEvents = new EventEmitter;

async function getVersion(): Promise<string> {
  try {
    const info = await stat(paths.workspacesFile);
    return `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      return "";
    throw e;
  }
}

async function readYAML(file: string): Promise<unknown> {
  try {
    return YAML.parse(await readFile(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      return undefined;
    throw e;
  }
}

async function loadState(version: string): Promise<LoadedState> {
  const written = new Map<string, string>();
  const parsed = (await readYAML(paths.workspacesFile) ?? {}) as OldState & StoredState;
  //A file with `tasks` is from before the split (its `workspaces`, if any, are the shared ones of even older versions)
  const old = Boolean(parsed.tasks);
  const backup = parsed.tasks && (parsed.workspaces || parsed.tasks.some(t => t.workspace !== undefined || t.workFolder)) ? ".pre-merge"
    : old ? ".pre-split"
      : "";
  const stored = ((old ? parsed.tasks : parsed.workspaces) ?? []) as NonNullable<OldState["tasks"]>;
  if (!old)
    written.set(paths.workspacesFile, JSON.stringify(toStored(stored as Workspace[])));
  const workspaces = await Promise.all(stored.map(async t => {
    const { workspace: sharedWorkspace, workFolder, pr, workLocations, todos, ...workspace } = t; //work locations used to belong to the workspace
    const parts: { conversations?: Conversation[] } = {};
    for (const part of Object.keys(workspaceParts) as WorkspacePart[]) {
      if (old || !isValidWorkspaceId(workspace.id)) {
        parts[part] = workspace[part] as never;
        continue;
      }
      const file = getWorkspacePartPath(workspace.id!, part);
      const content = (await readYAML(file) ?? {}) as Record<string, unknown>;
      parts[part] = content[part] as never;
      written.set(file, JSON.stringify(content[part] ?? []));
    }
    return {
      ...workspace,
      updated: t.updated ?? t.started,
      folders: workspace.folders ?? migrateFolders(parsed, sharedWorkspace, workFolder),
      conversations: withoutTerminals(parts.conversations ?? [])
    } as Workspace;
  }));
  return { state: { workspaces }, version, written, backup };
}

/** Older versions also had terminals (bash shells in the browser) among the conversations: they are dropped. Their
    logs are deleted by removeTerminalLogs */
function withoutTerminals(conversations: Array<Conversation & { type?: string }>): Conversation[] {
  return conversations.filter(conv => conv.type !== "terminal").map(({ type, ...conv }) => conv);
}

/** Delete the logs of the terminals of older versions (`workspaces/<workspace id>/terminals/`) */
export async function removeTerminalLogs() {
  const workspaceIds = await readdir(paths.workspacesDir).catch(() => []);
  await Promise.all(workspaceIds.filter(isValidWorkspaceId).map(id => rm(path.join(getWorkspaceDir(id), "terminals"), { recursive: true, force: true })));
}

/** Delete the todo lists that workspaces had until January 2027 (`workspaces/<workspace id>/todos.yml`) */
export async function removeTodoLists() {
  const workspaceIds = await readdir(paths.workspacesDir).catch(() => []);
  await Promise.all(workspaceIds.filter(isValidWorkspaceId).map(id => rm(path.join(getWorkspaceDir(id), "todos.yml"), { force: true })));
}

/** The folders of a workspace from before workspaces had folders of their own. First they had a single working folder
    (`workFolder`), then they shared the folders of an old-style shared workspace (`workspace`, the id of one of the
    `workspaces`). Each gets a copy of those folders; one whose shared workspace is gone gets none */
function migrateFolders(parsed: OldState, sharedWorkspace?: string, workFolder?: WorkFolder): WorkFolder[] {
  const copy = (folder: WorkFolder): WorkFolder => ({ type: String(folder.type), value: String(folder.value ?? "") });
  if (sharedWorkspace !== undefined)
    return (parsed.workspaces?.find(w => w.id === sharedWorkspace)?.folders ?? []).map(copy);
  return workFolder ? [copy(workFolder)] : [];
}

/** The state as it is on disk. It is kept in memory: workspaces.yml is only read again when someone else wrote it
    (the files in the workspace folders aren't checked, only the backend writes them). Each call gets its own copy, so
    changing it changes nothing: use updateState */
export async function readState(): Promise<HooivorkState> {
  return structuredClone((await getLoadedState()).state);
}

async function getLoadedState(): Promise<LoadedState> {
  const version = await getVersion();
  if (!loaded || loaded.version !== version) {
    const current = { version, promise: loadState(version) };
    loaded = current;
    current.promise.catch(() => {
      if (loaded === current) //read it again next time
        loaded = null;
    });
  }
  return await loaded.promise;
}

/** The workspaces as workspaces.yml stores them: without the parts in their own files */
function toStored(workspaces: Workspace[]): StoredState {
  return {
    workspaces: workspaces.map(workspace => {
      if (!isValidWorkspaceId(workspace.id))
        return workspace;
      const { conversations, ...rest } = workspace;
      return rest;
    })
  };
}

/** The YAML of conversations, by their JSON. Making YAML is slow (tens of milliseconds for a workspace with hundreds of
    conversations, during which the backend does nothing else), and an update changes only one or two of them */
let conversationYAML = new Map<string, string>();

/** The YAML of a workspace's conversations.yml: the same text as YAML.stringify gives, but only made for the
    conversations that changed. */
export function stringifyConversations(conversations: Conversation[]): string {
  if (!conversations.length)
    return YAML.stringify({ conversations });
  const header = "conversations:\n";
  return header + conversations.map(conv => {
    const json = JSON.stringify(conv);
    let text = conversationYAML.get(json);
    if (text === undefined)
      conversationYAML.set(json, text = YAML.stringify({ conversations: [conv] }).slice(header.length));
    return text;
  }).join("");
}

/** Forget the YAML of conversations as they no longer are, once there is more of it than of the current ones */
function pruneConversationYAML(state: HooivorkState) {
  const conversations = state.workspaces.flatMap(workspace => workspace.conversations);
  if (conversationYAML.size <= conversations.length + 500)
    return;
  const current = new Map<string, string>();
  for (const conv of conversations) {
    const json = JSON.stringify(conv);
    const text = conversationYAML.get(json);
    if (text !== undefined)
      current.set(json, text);
  }
  conversationYAML = current;
}

async function writeFileAtomic(file: string, text: string) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  await writeFile(tmp, text);
  await rename(tmp, file); //atomic replace so a crash never leaves a half-written file
}

/** Write the files whose content changed: first the workspace folders, then workspaces.yml. So a file from before the split
    keeps the conversations until they are in their own files. A conversation that moves to another workspace
    is written to that workspace first: a crash in between leaves it in both rather than in neither */
async function writeState(state: HooivorkState, previous: LoadedState): Promise<LoadedState> {
  const written = new Map(previous.written);
  const previousCount = new Map(previous.state.workspaces.map(workspace => [workspace.id, workspace.conversations.length]));
  const changed: Array<{ file: string; json: string; text: () => string; growth: number }> = [];
  for (const workspace of state.workspaces) {
    if (!isValidWorkspaceId(workspace.id))
      continue;
    for (const part of Object.keys(workspaceParts) as WorkspacePart[]) {
      const value = workspace[part] ?? [];
      const file = getWorkspacePartPath(workspace.id, part);
      const json = JSON.stringify(value);
      if (written.get(file) !== json)
        changed.push({ file, json, text: () => part === "conversations" ? stringifyConversations(workspace.conversations) : YAML.stringify({ [part]: value }), growth: part === "conversations" ? value.length - (previousCount.get(workspace.id) ?? 0) : 0 });
    }
  }
  changed.sort((a, b) => b.growth - a.growth);
  for (const { file, json, text } of changed) {
    await writeFileAtomic(file, text());
    written.set(file, json);
  }
  pruneConversationYAML(state);

  const stored = toStored(state.workspaces);
  const json = JSON.stringify(stored);
  if (written.get(paths.workspacesFile) !== json) {
    if (previous.backup) {
      try {
        await copyFile(paths.workspacesFile, paths.workspacesFile + previous.backup, constants.COPYFILE_EXCL);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") //an older backup stays
          throw e;
      }
    }
    await writeFileAtomic(paths.workspacesFile, YAML.stringify(stored));
    written.set(paths.workspacesFile, json);
  }
  return { state: structuredClone(state), version: await getVersion(), written, backup: "" };
}

let queue: Promise<unknown> = Promise.resolve();

/** Read, modify and write the state. Updates run one at a time: this process is the only writer of the files */
export function updateState<T>(updater: (state: HooivorkState) => T | Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const previous = await getLoadedState();
    const state = structuredClone(previous.state);
    const result = await updater(state);
    try {
      const next = await writeState(state, previous);
      loaded = { version: next.version, promise: Promise.resolve(next) };
    } catch (e) {
      loaded = null; //some files may have been written: read them all again
      throw e;
    }
    stateEvents.emit("changed");
    return result;
  });
  queue = run.catch(() => { }); //a failed update must not block the next ones
  return run;
}

export function getWorkspace(state: HooivorkState, workspaceId: string): Workspace {
  const workspace = state.workspaces.find(t => t.id === workspaceId);
  if (!workspace)
    throw new Error(`No such workspace '${workspaceId}'`);
  return workspace;
}

/** Mark a workspace as updated now */
export function touchWorkspace(workspace: Workspace) {
  workspace.updated = new Date().toISOString();
}

export function newWorkspaceId() {
  return randomUUID();
}

export function newConversationId() {
  return randomBytes(6).toString("hex");
}

export function getConversation(state: HooivorkState, workspaceId: string, convId: string): Conversation {
  const conv = getWorkspace(state, workspaceId).conversations.find(c => c.id === convId);
  if (!conv)
    throw new Error(`No such conversation '${convId}'`);
  return conv;
}

/** Find a conversation in any workspace */
export function findConversation(state: HooivorkState, convId: string): Conversation | undefined {
  for (const workspace of state.workspaces) {
    const conv = workspace.conversations.find(c => c.id === convId);
    if (conv)
      return conv;
  }
  return undefined;
}

/** The workspace a conversation belongs to, in any workspace */
export function findConversationWorkspace(state: HooivorkState, convId: string): Workspace | undefined {
  return state.workspaces.find(workspace => workspace.conversations.some(c => c.id === convId));
}

/** Record that a message was exchanged in a conversation just now (see Conversation.lastMessage) */
export async function setLastMessage(convId: string): Promise<void> {
  await updateState(state => {
    const conv = findConversation(state, convId);
    if (conv)
      conv.lastMessage = new Date().toISOString();
  });
}

let unreadQueue: Promise<unknown> = Promise.resolve();

/** Mark a conversation unread or read. Only writes the state file if that changes anything. These run one at a
    time, so marking read right after marking unread can't see the state from before */
export function setUnread(convId: string, unread: boolean): Promise<void> {
  const run = unreadQueue.then(async () => {
    if (Boolean(findConversation(await readState(), convId)?.unread) === unread)
      return;
    await updateState(state => {
      const conv = findConversation(state, convId);
      if (conv && unread && !conv.archived) //an archived conversation is done with: nothing to read
        conv.unread = true;
      else if (conv)
        delete conv.unread;
    });
  });
  unreadQueue = run.catch(() => { });
  return run;
}

/** The absolute path of a working folder */
export async function resolveWorkFolder(wf: WorkFolder): Promise<string> {
  return await getWorkFolderType(wf.type).resolve(wf.value);
}

export function describeWorkFolder(wf: WorkFolder): string {
  try {
    return getWorkFolderType(wf.type).describe(wf.value);
  } catch {
    return `${wf.type}${wf.value ? ` ${wf.value}` : ""}`; //its plugin isn't loaded
  }
}

/** The folders of a workspace as absolute paths: the primary folder (throws if it can't be resolved) and the others.
    A secondary folder that can't be resolved is left out, with the error in `errors` */
export async function resolveWorkspaceFolders(workspace: Workspace): Promise<{ primary: string; additional: string[]; errors: string[] }> {
  if (!workspace.folders.length)
    throw new Error(`Workspace '${workspace.title}' has no folders`);
  const primary = await resolveWorkFolder(workspace.folders[0]);
  const additional: string[] = [];
  const errors: string[] = [];
  for (const folder of workspace.folders.slice(1)) {
    try {
      const resolved = await resolveWorkFolder(folder);
      if (resolved !== primary && !additional.includes(resolved))
        additional.push(resolved);
    } catch (e) {
      errors.push(`${describeWorkFolder(folder)}: ${(e as Error).message}`);
    }
  }
  return { primary, additional, errors };
}
