/* Hooivork state: ~/.hooivork/workspaces.yml holds the workspaces (called tasks in the code) and their conversations. It
   stays small: anything big (terminal logs) goes into the task's own folder, and Claude keeps its transcripts itself
   in ~/.claude/projects. */

import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { constants, copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import * as path from "node:path";
import * as YAML from "yaml";
import { expandHome, paths } from "./config.ts";
import { getWorkFolderType } from "./plugins.ts";
import type { SummaryResume } from "./summaryresume.ts";

/** A folder of a task. `type` is "folder" (value: its path) or a type added by a plugin, see plugins.ts */
export interface WorkFolder {
  type: string;
  value: string;
}

export interface Conversation {
  /** Our own id for the conversation (known before Claude assigns a session id). For a terminal also the name of its
      log folder */
  id: string;
  /** A Claude Code conversation (the default) or a terminal (a bash shell, see terminals.ts) */
  type?: "claude" | "terminal";
  /** Claude session id (used for resuming, and for `claude --resume` in a terminal). Empty until the first turn starts */
  sessionId: string;
  /** For a Claude conversation: Claude's title for its session, unless you gave it a name (`nameSetByUser`) */
  name: string;
  /** You gave the conversation its name (when starting it, or in its settings): it doesn't follow Claude's title */
  nameSetByUser?: boolean;
  /** The first prompt. Empty for a terminal */
  prompt: string;
  /** ISO date */
  started: string;
  /** When the last message was exchanged (ISO date): you sent one, or a turn ended (for a terminal: a command
      ended, or the shell exited). Not set for conversations from before this was stored: then `started` counts */
  lastMessage?: string;
  /** The folder the conversation was started in (the task's working folder at that time) */
  startFolder: string;
  /** The working folder of the conversation's Claude session, as reported by Claude when the session started. Claude
      keeps the transcript under it, and every turn is started in it. Not updated when Claude cd's elsewhere */
  cwd: string;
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
  /** You dismissed what the conversation wanted from you (a question, a request, or a turn to resume). Cleared
      when the next turn starts */
  dismissed?: boolean;
  /** When you (or Claude, asked by you) archived the conversation or terminal (ISO date). It is then read-only and
      hidden from the list unless archived ones are shown. Only a Claude conversation that is Done or Dismissed, or a
      terminal whose shell has ended, can be archived */
  archived?: string;
  /** What the conversation waits for (see blockers.ts), in the order they were added. Also the ones that are over
      (`handled`), for their history */
  blockers?: Blocker[];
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

/** Who added or completed a todo item: "you" (in the UI), or Claude in a conversation, with the id of its tool call
    (to link to that spot in the chat). Not set for items from before this was recorded */
export type TodoActor = "you" | {
  convId: string;
  /** The tool call's id (eg. "toolu_…"), if Claude Code passed it */
  toolUseId?: string;
};

/** An item on a task's todo list */
export interface Todo {
  /** Random hex, see newTodoId */
  id: string;
  title: string;
  /** When it was added (ISO date) */
  created: string;
  /** When it was completed (ISO date). Not set while it's still to do */
  done?: string;
  /** Who added it */
  createdBy?: TodoActor;
  /** Who completed it. Not set while it's still to do */
  doneBy?: TodoActor;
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

/** A workspace in the UI: a title, the folders it works in, and its conversations and todo list */
export interface Task {
  /** A random UUID, also the name of the task's folder in ~/.hooivork/workspaces/ */
  id: string;
  title: string;
  /** When the task was created (ISO date) */
  started: string;
  /** When the task or one of its conversations was last changed through Hooivork (ISO date) */
  updated: string;
  /** Where the task works, like the folders of a VS Code workspace. Claude and shells start in the first (primary)
      folder; Claude also gets the others as additional directories. Should have at least one */
  folders: WorkFolder[];
  conversations: Conversation[];
  /** The task's todo list, in the order the items were added */
  todos?: Todo[];
}

export interface HooivorkState {
  tasks: Task[];
}

/** What workspaces.yml looked like before tasks had folders of their own */
interface OldState {
  workspaces?: Array<{ id: string; folders?: WorkFolder[] }>;
  /** `pr`: the URL of a linked pull request, which tasks no longer have. `workLocations`: now kept per conversation,
      the ones a task had are dropped */
  tasks?: Array<Partial<Task> & { workspace?: string; workFolder?: WorkFolder; pr?: string; workLocations?: WorkLocation[] }>;
}

/** The file that was read is from before tasks had folders of their own: keep a copy before it is first written */
let backupBeforeWrite = false;

/** Emits "changed" after the state file was written */
export const stateEvents = new EventEmitter;

export async function readState(): Promise<HooivorkState> {
  let text: string;
  try {
    text = await readFile(paths.tasksFile, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      return { tasks: [] };
    throw e;
  }
  const parsed = (YAML.parse(text) ?? {}) as OldState;
  backupBeforeWrite = Boolean(parsed.workspaces) || Boolean(parsed.tasks?.some(t => t.workspace !== undefined || t.workFolder));
  const state: HooivorkState = {
    tasks: (parsed.tasks ?? []).map(t => {
      const { workspace, workFolder, pr, workLocations, ...task } = t; //work locations used to belong to the task
      return {
        ...task,
        updated: t.updated ?? t.started,
        folders: task.folders ?? migrateFolders(parsed, workspace, workFolder),
        conversations: t.conversations ?? []
      } as Task;
    })
  };
  return state;
}

/** The folders of a task from before tasks had folders of their own. First tasks had a single working folder
    (`workFolder`), then they shared workspaces (`workspace`, the id of one of the `workspaces`). Each task gets a
    copy of its workspace's folders; a task whose workspace is gone gets none */
function migrateFolders(parsed: OldState, workspace?: string, workFolder?: WorkFolder): WorkFolder[] {
  const copy = (folder: WorkFolder): WorkFolder => ({ type: String(folder.type), value: String(folder.value ?? "") });
  if (workspace !== undefined)
    return (parsed.workspaces?.find(w => w.id === workspace)?.folders ?? []).map(copy);
  return workFolder ? [copy(workFolder)] : [];
}

async function writeState(state: HooivorkState) {
  await mkdir(path.dirname(paths.tasksFile), { recursive: true });
  if (backupBeforeWrite) {
    try {
      await copyFile(paths.tasksFile, paths.tasksFile + ".pre-merge", constants.COPYFILE_EXCL);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") //an older backup stays
        throw e;
    }
    backupBeforeWrite = false;
  }
  const tmp = paths.tasksFile + ".tmp";
  await writeFile(tmp, YAML.stringify(state));
  await rename(tmp, paths.tasksFile); //atomic replace so a crash never leaves a half-written state file
}

let queue: Promise<unknown> = Promise.resolve();

/** Read, modify and write the state. Updates run one at a time: this process is the only writer of the file */
export function updateState<T>(updater: (state: HooivorkState) => T | Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const state = await readState();
    const result = await updater(state);
    await writeState(state);
    stateEvents.emit("changed");
    return result;
  });
  queue = run.catch(() => { }); //a failed update must not block the next ones
  return run;
}

export function getTask(state: HooivorkState, taskId: string): Task {
  const task = state.tasks.find(t => t.id === taskId);
  if (!task)
    throw new Error(`No such workspace '${taskId}'`);
  return task;
}

/** Mark a task as updated now */
export function touchTask(task: Task) {
  task.updated = new Date().toISOString();
}

export function newTaskId() {
  return randomUUID();
}

export function newConversationId() {
  return randomBytes(6).toString("hex");
}

export function newTodoId() {
  return randomBytes(6).toString("hex");
}

export function getTodo(task: Task, todoId: string): Todo {
  const todo = task.todos?.find(t => t.id === todoId);
  if (!todo)
    throw new Error(`No such todo item '${todoId}'`);
  return todo;
}

export function getConversation(state: HooivorkState, taskId: string, convId: string): Conversation {
  const conv = getTask(state, taskId).conversations.find(c => c.id === convId);
  if (!conv)
    throw new Error(`No such conversation '${convId}'`);
  return conv;
}

/** Find a conversation in any task */
export function findConversation(state: HooivorkState, convId: string): Conversation | undefined {
  for (const task of state.tasks) {
    const conv = task.conversations.find(c => c.id === convId);
    if (conv)
      return conv;
  }
  return undefined;
}

/** The task a conversation belongs to, in any task */
export function findConversationTask(state: HooivorkState, convId: string): Task | undefined {
  return state.tasks.find(task => task.conversations.some(c => c.id === convId));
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

/** The folders of a task as absolute paths: the primary folder (throws if it can't be resolved) and the others.
    A secondary folder that can't be resolved is left out, with the error in `errors` */
export async function resolveTaskFolders(task: Task): Promise<{ primary: string; additional: string[]; errors: string[] }> {
  if (!task.folders.length)
    throw new Error(`Workspace '${task.title}' has no folders`);
  const primary = await resolveWorkFolder(task.folders[0]);
  const additional: string[] = [];
  const errors: string[] = [];
  for (const folder of task.folders.slice(1)) {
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
