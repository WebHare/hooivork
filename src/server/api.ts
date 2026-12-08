/* The API for the browser UI. Every function here is callable as POST /api/<name> with its parameter as JSON body
   (see main.ts), and typed on the client through the API type (see client/api.ts).

   The API is request/response only. What changes by itself (streaming text, terminal output, "something changed")
   is pushed over the WebSocket, see push.ts. */

import { mkdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { permissionModes } from "../shared/conversations.ts";
import { removeChatLog, writeChatLog } from "./chatlog.ts";
import { findForkPoint, getContextTokens, readTranscript, renderSummaryStep, sessionsToChatItems, renderUserText, type ChatItem } from "./chatmodel.ts";
import { getConversationSessions, parseResumePrompt, type SummaryResume } from "./summaryresume.ts";
import { findCommand } from "./commands.ts";
import type { SlashCommandSource } from "./slashcommands.ts";
import type { McpServerTools, McpToolSource } from "./mcptools.ts";
import { callbackPath as signInCallbackPath, type McpSignIns, type SignInStarted, type SignInStatus } from "./mcpsignin.ts";
import type { SlashCommandInfo } from "../shared/commands.ts";
import type { SummaryStep, TranscriptMessage } from "./chatmodel.ts";
import { getContextStats, type ContextStats } from "./contextstats.ts";
import { loadModels } from "./models.ts";
import { getTurnUsage, readSubagentTranscripts, type TurnUsage } from "./turnusage.ts";
import { forkSession } from "@anthropic-ai/claude-agent-sdk";
import { checkClaude, getResumeCommand, openFolderInTerminal, openInTerminal } from "./claude.ts";
import { checkPromptImages } from "./imagetool.ts";
import type { PromptImage } from "../shared/images.ts";
import type { PromptFile } from "../shared/files.ts";
import { checkPromptFiles, describeSentFiles, removeSentFiles, savePromptFiles, takeBackSentFiles } from "./promptfiles.ts";
import { homeDir, getBlockersDir, getConversationFilesDir, getConversationLogPath, getTaskDir, getTerminalDir, isValidNewDraftId } from "./config.ts";
import { getConversationFolders, getFileDiff, getFileWebLink, readFileView, type FileDiff, type FileView } from "./filelinks.ts";
import type { ConversationRunner, LiveState } from "./conversations.ts";
import { getLoadedPlugins, getSettingsAction, getWorkFolderType, getWorkFolderTypes, getWorkspaceAction, listPlugins, updatePlugin, type WorkspaceContext } from "./plugins.ts";
import { readSettings, updateSettings, type Settings } from "./settings.ts";
import type { Listener } from "../shared/settings.ts";
import type { ListenerStatus, Listeners } from "./listeners.ts";
import { conversationIdOfDraft, draftIdOfConversation } from "../shared/links.ts";
import { describeWorkFolder, findConversation, findConversationTask, getConversation, getTask, getTodo, newConversationId, newTaskId, readState, resolveTaskFolders, resolveWorkFolder, touchTask, updateState, type Blocker, type Conversation, type Task, type TurnState, type WorkFolder } from "./state.ts";
import type { TerminalRunner, TerminalStatus } from "./terminals.ts";
import type { UsageMonitor } from "./usage.ts";
import type { UsageReport } from "../shared/usage.ts";
import type { UpdateMonitor } from "./updates.ts";
import type { UpdateStatus } from "../shared/updates.ts";
import { addTodo, listTodos } from "./todos.ts";
import { describeHandedOverFiles, discardDraft, getDrafts, getDraftSummary, moveDraft, removeDraft, removeDraftFile, saveDraft, setConversationDraft, takeDraftFiles, type Draft, type Drafts } from "./drafts.ts";
import { existsSync, readFileSync } from "node:fs";
import { canRestart, dismissRestartRequest, getRestartRequest, restartBackend } from "./restart.ts";
import type { RestartImpact } from "../shared/restart.ts";
import { addWorkLocation, removeWorkLocation } from "./worklocations.ts";
import { listFolders } from "./folders.ts";
import { getChangedFileDiff, getChangedFiles, getCommitList } from "./git.ts";
import type { RequestAnswer } from "./toolrequests.ts";
import { acceptBlocker, findBlocker, getContinueMessage, handleBlockers, listChecks, openBlockers, readCheck, removeBlocker, removeBlockerHistory, resumeBlocker, updateBlocker, type BlockerRunner } from "./blockers.ts";

export type StatusKey = "resume" | "working" | "input" | "question" | "unblocked" | "unread" | "background" | "blocked" | "done" | "dismissed" | "error" | "new" | "shell" | "ended" | "archived" | "draft";

const statusLabels: Record<StatusKey, string> = {
  resume: "Resume",
  working: "Working",
  input: "Needs your input",
  question: "Has a question",
  unblocked: "Unblocked",
  unread: "Unread",
  background: "Background task",
  blocked: "Blocked",
  done: "Done",
  dismissed: "Dismissed",
  error: "Error",
  new: "Not started",
  shell: "Ready",
  ended: "Shell ended",
  archived: "Archived",
  draft: "Draft"
};

export interface Services {
  conversations: ConversationRunner;
  terminals: TerminalRunner;
  /** Checks the blockers. Not in most tests */
  blockers?: BlockerRunner;
  /** Claude's plan usage limits, for the usage meter. Not in the tests: it would start the real Claude Code */
  usage?: UsageMonitor;
  /** The update status of Hooivork's own checkout, for the update indicator. Not in the tests */
  updates?: UpdateMonitor;
  /** Claude Code's commands and skills, for the menu of the message box. Not in most tests: it would start the real
      Claude Code */
  slashCommands?: SlashCommandSource;
  /** Lists the MCP tools for Settings > Blockers. Not in most tests */
  mcpTools?: McpToolSource;
  /** Signs in to MCP servers, for the /mcp dialog. Not in most tests */
  mcpSignIns?: McpSignIns;
  /** The address of config.yml, and the extra listeners (see listeners.ts). Set by main.ts; not in the tests */
  listeners?: { main: Listener; listeners: Listeners };
}

/** Check a permission mode chosen for a conversation. "" is Claude Code's default */
function checkPermissionMode(mode: string | undefined) {
  if (mode !== undefined && mode !== "" && !permissionModes.includes(mode))
    throw new Error(`Unknown permission mode '${mode}'`);
}

/** Check a model chosen for a conversation: an alias (the UI offers a fixed list) or a full model id. "" is Claude
    Code's default */
function checkModel(model: string | undefined) {
  if (model !== undefined && !/^[\w.\-\[\]]{0,100}$/.test(model))
    throw new Error(`Invalid model '${model}'`);
}

function isTerminal(conv: Conversation) {
  return conv.type === "terminal";
}

/** What a turn cut off by a restart was doing, after "Resume - " */
const resumeLabels: Record<TurnState, string> = {
  working: "Working",
  input: "Needed input",
  error: "Error"
};

/** A resolved or stopped blocker that waits for you */
const isEnded = (blocker: Blocker) => blocker.state === "resolved" || blocker.state === "stopped";

function getStatus(conv: Conversation, live: LiveState, hasRun: boolean): StatusKey {
  if (live.requests.length)
    return "input";
  if (live.running)
    return "working";
  if (live.error)
    return "error";
  if (conv.turnState && !hasRun)
    return "resume";
  if (conv.question)
    return "question";
  const blockers = openBlockers(conv);
  if (blockers.some(isEnded))
    return "unblocked";
  if (blockers.some(b => b.state === "proposed")) //you have to accept or reject it
    return "question";
  if (live.background.length)
    return "background";
  if (blockers.some(b => b.state === "active"))
    return "blocked";
  if (conv.dismissed)
    return "dismissed";
  return conv.sessionId ? "done" : "new";
}

/** The statuses that a message you started typing in the conversation's message box (its draft) turns into Draft:
    the conversation waits for that message. It goes back when you send it or clear the message box */
const draftable: StatusKey[] = ["done", "dismissed", "new"];

/** The status as the lists show it: Draft instead of Done, Dismissed or Not started when the conversation's draft
    has text. Not used for what you can do with it (dismiss, archive) */
function withDraft<T extends { status: StatusKey; label: string; detail: string }>(status: T, hasDraft: boolean): T {
  return hasDraft && draftable.includes(status.status) ? { ...status, status: "draft", label: statusLabels.draft, detail: "" } : status;
}

/** The status of a Claude conversation, with its label and detail: what Claude wants, what the background tasks do,
    or the summaries of the blockers */
function getClaudeStatus(conv: Conversation, conversations: ConversationRunner) {
  const live = conversations.getLive(conv.id);
  const status = getStatus(conv, live, conversations.hasRun(conv.id));
  const blockers = openBlockers(conv);
  const active = blockers.filter(b => b.state === "active");
  const label = status === "resume" ? `Resume - ${resumeLabels[conv.turnState!]}`
    : status === "background" && live.background.length > 1 ? `${live.background.length} background tasks`
    : status === "unblocked" && !blockers.some(b => b.state === "resolved") ? "Blocker stopped"
    : status === "blocked" && active.length > 1 ? `${active.length} blockers`
    : statusLabels[status];
  const detail = status === "question" ? conv.question ?? `accept blocker ${blockers.find(b => b.state === "proposed")?.summary ?? ""}`
    : status === "background" ? live.background.join("; ")
    : status === "unblocked" ? blockers.filter(isEnded).map(b => b.summary).join("; ")
    : status === "blocked" ? active.map(b => b.summary).join("; ")
    : "";
  return { status, label, detail, live };
}

/** A blocker as the UI gets it: also whether it's being checked now, and the message that continues the
    conversation once it's resolved */
function toBlockerRow(blocker: Blocker, blockers: BlockerRunner | undefined) {
  return {
    ...blocker,
    lastCheck: blocker.lastCheck ?? "",
    lastOutcome: blocker.lastOutcome ?? "",
    lastFinding: blocker.lastFinding ?? "",
    ended: blocker.ended ?? "",
    handled: blocker.handled ?? "",
    checking: blockers?.isChecking(blocker.id) ?? false,
    continueMessage: blocker.state === "resolved" ? getContinueMessage(blocker) : ""
  };
}

/** You can dismiss what a conversation wants from you: a question, a request, a turn to resume, or a resolved or
    stopped blocker */
const dismissable: StatusKey[] = ["resume", "input", "question", "unblocked"];

/** You can archive a Claude conversation that is done (also when dismissed), and a terminal whose shell has ended */
const archivable: StatusKey[] = ["done", "dismissed", "ended"];

/** An archived conversation or terminal is read-only: refuse what would change it or continue it */
function checkNotArchived(conv: Conversation) {
  if (conv.archived)
    throw new Error(`This ${isTerminal(conv) ? "terminal" : "conversation"} is archived: unarchive it first`);
}

/** A terminal's status, from what its shell is doing (see shellstate.ts) */
function getTerminalStatus(term: TerminalStatus): { status: StatusKey; label: string } {
  const shell = term.shell;
  if (!term.live || !shell)
    return { status: "ended", label: statusLabels.ended };
  if (shell.attention)
    return { status: "input", label: statusLabels.input };
  if (shell.running) {
    const command = shell.command.replace(/\s+/g, " ").trim();
    return { status: "working", label: command ? `Running: ${command.length > 40 ? command.slice(0, 40) + "…" : command}` : "Running" };
  }
  if (shell.exitCode)
    return { status: "error", label: `Failed (exit ${shell.exitCode})` };
  return { status: "shell", label: statusLabels.shell };
}

/** The status of a conversation or terminal, and for a terminal what its runner reports */
async function getConversationStatus(taskId: string, conv: Conversation, { conversations, terminals }: Services) {
  if (isTerminal(conv)) {
    const term = await terminals.getStatus({ taskId, convId: conv.id });
    return { ...getTerminalStatus(term), detail: "", term };
  }
  return { ...getClaudeStatus(conv, conversations), term: null };
}

/** A task's status is the most urgent one of its conversations and terminals, in this order. An unread one counts
    as unread, unless it has to be resumed, needs input, has a question or is working. A dismissed one counts as done */
/* "draft": the task has drafts for new conversations. Below what waits for you and what Claude is working on:
   it's yours to finish, but doesn't count as waiting */
const taskStatusOrder: StatusKey[] = ["resume", "input", "question", "unblocked", "unread", "working", "draft", "background", "blocked", "error", "done", "shell", "new", "ended"];
const taskStatusLabels: Partial<Record<StatusKey, string>> = { working: "Working" };

/** The statuses with which a conversation waits for you: a turn to resume, a permission request or a question */
const waitingStatuses: StatusKey[] = ["resume", "input", "question", "unblocked"];

/** A conversation waits for you when it has one of those statuses, or when it is unread and not working */
function isWaiting(status: StatusKey, unread: boolean) {
  return waitingStatuses.includes(status) || (unread && status !== "working");
}

function rankStatus(status: StatusKey, unread: boolean) {
  if (status === "dismissed")
    status = "done";
  return taskStatusOrder.indexOf(unread && !["resume", "input", "question", "unblocked", "working"].includes(status) ? "unread" : status);
}

function checkWorkFolder(workFolder: WorkFolder): WorkFolder {
  const type = getWorkFolderType(workFolder?.type);
  const value = type.input === "none" ? "" : String(workFolder.value ?? "").trim();
  if (type.input !== "none" && !value)
    throw new Error(`${type.valueTitle ?? "Value"} is required`);
  return { type: type.type, value };
}

function isSameFolder(a: WorkFolder, b: WorkFolder) {
  return a.type === b.type && a.value === b.value;
}

/** What a plugin gets to work with for a task (see WorkspaceContext in plugins.ts). Its dataDir isn't created */
async function getWorkspaceContext(task: Task, plugin: string): Promise<WorkspaceContext> {
  const folders: string[] = [];
  for (const folder of task.folders) {
    try {
      const resolved = await resolveWorkFolder(folder);
      if (!folders.includes(resolved))
        folders.push(resolved);
    } catch {
      //left out: the workspace's dialog shows the error
    }
  }
  return { taskId: task.id, title: task.title, folders, dataDir: path.join(getTaskDir(task.id), plugin) };
}

/** Tell the plugins that follow workspaces that a task's properties changed. Their errors don't undo the change */
async function notifyWorkspaceChanged(taskId: string) {
  const following = getLoadedPlugins().filter(plugin => plugin.workspaceChanged);
  if (!following.length)
    return;
  const task = getTask(await readState(), taskId);
  for (const plugin of following) {
    try {
      await plugin.workspaceChanged!(await getWorkspaceContext(task, plugin.name));
    } catch (e) {
      console.error(`Plugin '${plugin.name}' failed to follow the change of workspace '${task.title}': ${(e as Error).message}`);
    }
  }
}

/** Check the folders for a task: at least one, each valid, none twice */
function checkTaskFolders(folders: WorkFolder[]): WorkFolder[] {
  if (!Array.isArray(folders) || !folders.length)
    throw new Error("A workspace needs at least one folder");
  const checked: WorkFolder[] = [];
  for (const folder of folders) {
    const wf = checkWorkFolder(folder);
    if (checked.some(f => isSameFolder(f, wf)))
      throw new Error(`The workspace already has ${describeWorkFolder(wf)}`);
    checked.push(wf);
  }
  return checked;
}

/** Folders with what they resolve to, or why they can't be resolved */
async function describeFolders(folders: WorkFolder[]) {
  return await Promise.all(folders.map(async folder => {
    let resolved = "";
    let error = "";
    try {
      resolved = await resolveWorkFolder(folder);
    } catch (e) {
      error = (e as Error).message;
    }
    return { type: folder.type, value: folder.value, description: describeWorkFolder(folder), path: resolved, error };
  }));
}

/** The folders Claude Code runs in for a conversation's MCP servers (/mcp): its folder and the task's other folders.
    Without `convId`: those a new conversation of the task starts in */
async function getMcpFolders(taskId: string, convId?: string): Promise<{ cwd: string; additional: string[] }> {
  const state = await readState();
  if (!convId) {
    const { primary, additional } = await resolveTaskFolders(getTask(state, taskId));
    return { cwd: primary, additional };
  }
  const conv = getConversation(state, taskId, convId);
  if (isTerminal(conv))
    throw new Error("A terminal has no MCP servers");
  return { cwd: conv.cwd, additional: await getAdditionalFolders(taskId, convId, conv.cwd) };
}

/** The address the provider of an MCP server sends the browser back to after signing in: Hooivork's callback path,
    at the address the browser reaches Hooivork at */
function getSignInRedirectUri(origin: string): string | undefined {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return undefined; //eg. the VS Code view's webview
  return new URL(signInCallbackPath, url.origin).href;
}

/** The folders of the task that a conversation running in `cwd` gets as additional directories: all of them (the
    primary one too, if the conversation started elsewhere) except `cwd`. Folders that can't be resolved are left out */
async function getAdditionalFolders(taskId: string, convId: string, cwd: string): Promise<string[]> {
  const task = getTask(await readState(), taskId);
  const folders: string[] = withHandedOverFiles(taskId, convId, []);
  for (const folder of task.folders) {
    try {
      const resolved = await resolveWorkFolder(folder);
      if (resolved !== cwd && !folders.includes(resolved))
        folders.push(resolved);
    } catch {
      //left out: the workspace's dialog shows the error
    }
  }
  return folders;
}

/** What is known of the summary step whose message Claude hasn't written to its transcript yet: what was recorded
    of it, and the context of the session it summarized */
function getPendingStep(resume: SummaryResume | undefined, sessions: ReadonlyArray<{ sessionId: string; messages: readonly TranscriptMessage[] }>): SummaryStep {
  const summarized = sessions.find(session => session.sessionId === resume?.sessionId);
  return { resume, contextBefore: summarized && getContextTokens(summarized.messages) };
}

/** The work folders of a conversation, the only folders the file viewer may read from */
async function getChatFolders(taskId: string, convId: string) {
  const state = await readState();
  return await getConversationFolders(getTask(state, taskId), getConversation(state, taskId, convId));
}

/** The folders, and the folder with the files handed over with the conversation if it has one (see takeDraftFiles in
    drafts.ts): Claude may read those without asking, like the workspace's folders */
function withHandedOverFiles(taskId: string, convId: string, folders: string[]) {
  const files = getConversationFilesDir(taskId, convId);
  return existsSync(files) ? [...folders, files] : folders;
}

/** Hooivork's version, from its package.json (one level above src/ or dist/) */
const hooivorkVersion = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;
const backendStarted = new Date().toISOString();

/** Starts of conversations (see startConversation) run one after another. Two starts from the same draft would otherwise
    both see its conversation id as free and both take it */
let startTail: Promise<void> = Promise.resolve();
async function startLock(): Promise<{ [Symbol.dispose]: () => void }> {
  const previous = startTail;
  let release = () => {};
  startTail = new Promise<void>(resolve => release = resolve);
  await previous;
  return { [Symbol.dispose]: release };
}

export function createAPI(services: Services) {
  const { conversations, terminals } = services;
  return {
    async listTasks() {
      const state = await readState();
      return await Promise.all(state.tasks.map(async task => {
        //Archived conversations and terminals are done with: they don't count
        const active = task.conversations.filter(conv => !conv.archived);
        const drafts = await getDraftSummary(task.id);
        const statuses = await Promise.all(active.map(async conv => withDraft(await getConversationStatus(task.id, conv, services), drafts.withText.has(conv.id))));
        const working = statuses.filter(s => s.status === "working").length;
        const unread = active.filter(conv => conv.unread).length;
        const waiting = active.filter((conv, idx) => isWaiting(statuses[idx].status, Boolean(conv.unread))).length;
        const ranks = active.map((conv, idx) => rankStatus(statuses[idx].status, Boolean(conv.unread)));
        if (drafts.newDrafts)
          ranks.push(taskStatusOrder.indexOf("draft"));
        const best = Math.min(...ranks);
        const status: StatusKey | "" = taskStatusOrder[best] ?? "";
        /** For a blocked or unblocked task: the summaries of the blockers, of the conversations with that status */
        const statusDetail = status === "blocked" || status === "unblocked"
          ? statuses.filter(s => s.status === status).map(s => s.detail).filter(Boolean).join("; ")
          : "";
        return {
          id: task.id,
          title: task.title,
          /** The task's primary folder, and how many others it has */
          folder: task.folders[0] ? describeWorkFolder(task.folders[0]) : "",
          otherFolders: Math.max(task.folders.length - 1, 0),
          started: task.started,
          updated: task.updated,
          conversations: task.conversations.length,
          /** The number of items on the task's todo list, and how many of them are done */
          todos: task.todos?.length ?? 0,
          todosDone: task.todos?.filter(todo => todo.done).length ?? 0,
          working,
          unread,
          /** The number of conversations and terminals that wait for you (see isWaiting) */
          waiting,
          /** The most urgent status of its conversations and terminals, "" if it has none */
          status,
          statusLabel: status ? taskStatusLabels[status] ?? statusLabels[status] : "",
          statusDetail
        };
      }));
    },

    /** The ways to choose a working folder, for the task dialog */
    async getWorkFolderTypes() {
      return await Promise.all(getWorkFolderTypes().map(async type => {
        let options: Array<{ value: string; title: string }> = [];
        let error = "";
        try {
          options = await type.getOptions?.() ?? [];
        } catch (e) {
          error = (e as Error).message;
        }
        return { type: type.type, title: type.title, input: type.input, valueTitle: type.valueTitle ?? "", options, error };
      }));
    },

    /** About Hooivork, for the About page of the Settings dialog */
    async getAbout() {
      return {
        version: hooivorkVersion,
        nodeVersion: process.version,
        dataDir: homeDir,
        /** When this backend process started (ISO): it changes when the backend restarts */
        startedAt: backendStarted,
        /** Whether the backend can restart itself, see restartBackend */
        canRestart: canRestart()
      };
    },

    /** For the welcome page shown while there are no workspaces (see doc/ui.md): the user's home folder, and
        whether Claude conversations look like they can start. Starts Claude Code to ask whether it is logged in */
    async getWelcome() {
      return { homeFolder: os.homedir(), claude: await checkClaude() };
    },

    /** Restart the backend: ends every shell and cuts off running Claude turns, like stopping and starting it by hand.
        Only when it runs under its launcher (see restart.ts). Answers before it stops */
    async restartBackend() {
      await restartBackend();
    },

    /** What a restart would cut off now: the conversations with a running turn or background task, and the terminals
        running a command */
    async getRestartImpact(): Promise<RestartImpact> {
      const impact: RestartImpact = { conversations: [], terminals: 0 };
      for (const task of (await readState()).tasks)
        for (const conv of task.conversations) {
          if (!isTerminal(conv)) {
            //A running turn (also one that waits for an answer), or a background task that outlived its turn
            if (conversations.getLive(conv.id).running || getClaudeStatus(conv, conversations).status === "background")
              impact.conversations.push({ taskId: task.id, convId: conv.id, name: conv.name, workspace: task.title });
          } else if (!conv.archived && (await getConversationStatus(task.id, conv, services)).status === "working")
            impact.terminals++;
        }
      return impact;
    },

    /** Claude's pending request to restart the backend (the restart_hooivork tool), null if there is none */
    async getRestartRequest() {
      return getRestartRequest();
    },

    /** Cancel Claude's request to restart the backend, in every browser */
    async dismissRestartRequest({ id }: { id: string }) {
      dismissRestartRequest(id);
    },

    /** Every plugin that exists: whether it's enabled, its settings, and the items it adds to a workspace's context
        menu. See doc/plugins.md */
    async listPlugins() {
      return await listPlugins();
    },

    /** Enable or disable a plugin, or replace its settings. Every browser is told to fetch the plugins again */
    async updatePlugin({ name, enabled, settings }: { name: string; enabled?: boolean; settings?: Record<string, unknown> }) {
      await updatePlugin(name, { enabled, settings });
    },

    /** Run a settings action of a plugin: a button on its page in the Settings dialog. Returns the message to show */
    async runSettingsAction({ actionId }: { actionId: string }): Promise<{ message: string }> {
      const { action } = getSettingsAction(actionId);
      return { message: await action.run() };
    },

    /** Open macOS Terminal in the primary folder of a workspace. Fails if it has none, or it can't be resolved */
    async openTaskInTerminal({ taskId }: { taskId: string }) {
      const task = getTask(await readState(), taskId);
      if (!task.folders.length)
        throw new Error(`Workspace '${task.title}' has no folders`);
      await openFolderInTerminal(await resolveWorkFolder(task.folders[0]));
    },

    /** Open macOS Terminal in one of the folders of the folder list (see listFolders): only those, not any path */
    async openFolderInTerminal({ taskId, folder }: { taskId: string; folder: string }) {
      const row = (await listFolders(taskId)).find(f => f.id === folder);
      if (!row)
        throw new Error("Unknown folder");
      if (row.error)
        throw new Error(row.error);
      await openFolderInTerminal(row.id);
    },

    /** Run a workspace action of a plugin (see getWorkspaceActions) for a task */
    async runWorkspaceAction({ taskId, actionId }: { taskId: string; actionId: string }) {
      const { plugin, action } = getWorkspaceAction(actionId);
      const context = await getWorkspaceContext(getTask(await readState(), taskId), plugin);
      await mkdir(context.dataDir, { recursive: true });
      await action.run(context);
    },

    /** The folders of a workspace, for the folder list: its folders and the work locations of a conversation (see
        folders.ts) */
    async listFolders({ taskId, convId }: { taskId: string; convId?: string }) {
      return await listFolders(taskId, convId);
    },

    /** The commits of a folder since it left origin/main (see git.ts) and whether it has unstaged and staged changes */
    async getCommitList({ taskId, folder }: { taskId: string; folder: string }) {
      return await getCommitList(taskId, folder);
    },

    /** The changed files of one source of a folder: "unstaged", "staged" or the id of a commit (see git.ts) */
    async getChangedFiles({ taskId, folder, source }: { taskId: string; folder: string; source: string }) {
      return await getChangedFiles(taskId, folder, source);
    },

    /** The diff of one of those changed files. With the `version` of the last diff the caller got, the diff is null
        when the file hasn't changed since (see git.ts) */
    async getChangedFileDiff({ taskId, folder, file, source, version }: { taskId: string; folder: string; file: string; source: string; version?: string }) {
      return await getChangedFileDiff(taskId, folder, file, source, version ?? "");
    },

    async getTask({ taskId }: { taskId: string }) {
      const task = getTask(await readState(), taskId);
      /** Where its conversations and shells start: the primary folder */
      let workFolderPath = "";
      let workFolderError = "";
      /** The other folders, which Claude also gets */
      let additionalFolders: string[] = [];
      let additionalFolderErrors: string[] = [];
      try {
        const folders = await resolveTaskFolders(task);
        workFolderPath = folders.primary;
        additionalFolders = folders.additional;
        additionalFolderErrors = folders.errors;
      } catch (e) {
        workFolderError = (e as Error).message;
      }
      return {
        id: task.id, title: task.title, started: task.started, updated: task.updated,
        /** All its folders, the primary one first */
        folders: await describeFolders(task.folders),
        workFolderPath, workFolderError, additionalFolders, additionalFolderErrors
      };
    },

    /** Where a link to a workspace or conversation (see shared/links.ts) leads: the workspace and conversation to
        select, and `problem` when that isn't exactly what the link says. A conversation that moved to another
        workspace is found there. A draft for a new conversation that will become it (see shared/links.ts) is found
        too: convId is then the draft's id. A conversation that doesn't exist leaves only its workspace (convId ""),
        an unknown workspace leaves nothing (taskId ""). `archived`: the conversation is archived (it opens read-only) */
    async resolveConversationLink({ taskId, convId }: { taskId: string; convId?: string }) {
      const state = await readState();
      const task = state.tasks.find(t => t.id === taskId);
      if (convId) {
        const owner = task?.conversations.some(c => c.id === convId) ? task : findConversationTask(state, convId);
        const conv = owner?.conversations.find(c => c.id === convId);
        if (owner && conv)
          return { taskId: owner.id, convId, archived: Boolean(conv.archived), problem: "" };
        const draftId = draftIdOfConversation(convId);
        if (task && isValidNewDraftId(draftId) && Object.hasOwn(await getDrafts(task.id), draftId))
          return { taskId, convId: draftId, archived: false, problem: "" };
        if (task)
          return { taskId, convId: "", archived: false, problem: `The conversation of this link (${convId}) no longer exists in workspace '${task.title}', nor a draft for it` };
      } else if (task)
        return { taskId, convId: "", archived: false, problem: "" };
      return { taskId: "", convId: "", archived: false, problem: `The workspace of this link (${taskId}) no longer exists` };
    },

    /** What folders resolve to, or why they can't be resolved. For folders that aren't stored yet (the workspace dialog) */
    async resolveFolders({ folders }: { folders: WorkFolder[] }) {
      return await describeFolders(folders.map(checkWorkFolder));
    },

    /** Add a workspace. `folders`: at least one, the first is the primary folder. Returns its id */
    async addTask(data: { title: string; folders: WorkFolder[] }) {
      if (!data.title?.trim())
        throw new Error("A workspace needs a title");
      const folders = checkTaskFolders(data.folders);
      return await updateState(state => {
        const now = new Date().toISOString();
        const task: Task = {
          id: newTaskId(),
          title: data.title.trim(),
          started: now,
          updated: now,
          folders,
          conversations: []
        };
        state.tasks.push(task);
        return task.id;
      });
    },

    /** Change a workspace's properties. A change of folders applies to the next turn of its conversations; those that
        run keep the folder they started in */
    async updateTask(data: { taskId: string; title: string; folders: WorkFolder[] }) {
      if (!data.title?.trim())
        throw new Error("A workspace needs a title");
      const folders = checkTaskFolders(data.folders);
      await updateState(state => {
        const task = getTask(state, data.taskId);
        task.title = data.title.trim();
        task.folders = folders;
        touchTask(task);
      });
      await notifyWorkspaceChanged(data.taskId);
    },

    /* The task's todo list. Changing it doesn't count as updating the task: its "Last update" stays */

    /** All items of the task's todo list, done or not, in the order they were added */
    async listTodos({ taskId }: { taskId: string }) {
      return await listTodos(taskId);
    },

    /** Add an item to the end of the task's todo list. Returns its id */
    async addTodo({ taskId, title }: { taskId: string; title: string }) {
      return await addTodo(taskId, title, "you");
    },

    /** Change a todo item's title, or mark it done or not done. What's left out stays as it is */
    async updateTodo({ taskId, todoId, title, done }: { taskId: string; todoId: string; title?: string; done?: boolean }) {
      if (title !== undefined && !title.trim())
        throw new Error("A todo item needs a title");
      await updateState(state => {
        const todo = getTodo(getTask(state, taskId), todoId);
        if (title !== undefined)
          todo.title = title.trim();
        if (done && !todo.done) {
          todo.done = new Date().toISOString();
          todo.doneBy = "you";
        } else if (done === false) {
          delete todo.done;
          delete todo.doneBy;
        }
      });
    },

    async deleteTodo({ taskId, todoId }: { taskId: string; todoId: string }) {
      await updateState(state => {
        const task = getTask(state, taskId);
        getTodo(task, todoId);
        task.todos = task.todos!.filter(t => t.id !== todoId);
      });
    },

    /* The work locations: the git checkouts Claude listed for a conversation (see worklocations.ts). Changing them
       doesn't count as updating the task either */

    /** List a git checkout that the user picked for a conversation, as Claude does (see worklocations.ts). The folder
        must be absolute */
    async addWorkLocation({ taskId, convId, folder }: { taskId: string; convId: string; folder: string }) {
      if (typeof folder !== "string" || !path.isAbsolute(folder))
        throw new Error("A work location needs an absolute folder");
      await addWorkLocation(taskId, convId, folder);
    },

    /** Forget a work location of a conversation. Its folder is kept */
    async removeWorkLocation({ taskId, convId, location }: { taskId: string; convId: string; location: string }) {
      await removeWorkLocation(taskId, convId, location);
    },

    /** Delete a task. Running Claude turns are interrupted, shells are stopped and the task's folder (the logs of
        its terminals and conversations) is deleted. Claude's transcripts stay in ~/.claude */
    async deleteTask({ taskId }: { taskId: string }) {
      const task = getTask(await readState(), taskId);
      for (const conv of task.conversations)
        conversations.interrupt(conv.id);
      terminals.killTask(taskId);
      await updateState(state => {
        state.tasks = state.tasks.filter(t => t.id !== taskId);
      });
      await rm(getTaskDir(taskId), { recursive: true, force: true });
    },

    async listConversations({ taskId }: { taskId: string }) {
      const task = getTask(await readState(), taskId);
      const drafts = await getDraftSummary(taskId);
      return await Promise.all(task.conversations.map(async conv => {
        if (isTerminal(conv)) {
          const { status, label, term } = await getConversationStatus(taskId, conv, services);
          return {
            id: conv.id,
            name: conv.name,
            type: "terminal" as const,
            status: conv.archived ? "archived" as const : status,
            statusLabel: conv.archived ? statusLabels.archived : label,
            statusDetail: "",
            cwd: term?.cwd || conv.cwd,
            started: conv.started,
            /** When the last message was exchanged (ISO date), see Conversation.lastMessage */
            lastMessage: conv.lastMessage ?? conv.started,
            canStop: Boolean(term?.live),
            /** It can move to another workspace: only while its shell doesn't run, see moveConversation */
            canMove: !terminals.isRunning({ taskId, convId: conv.id }),
            canDismiss: false,
            canSend: false,
            question: "",
            /** When it was archived (ISO date), "" if it isn't. It is read-only then, see archiveConversation */
            archived: conv.archived ?? "",
            /** Its shell has ended: see archiveConversation */
            canArchive: !conv.archived && archivable.includes(status),
            /** A command ended, or the shell exited, since you last looked at it */
            unread: Boolean(conv.unread),
            blockers: [] as Array<ReturnType<typeof toBlockerRow>>
          };
        }
        const claudeStatus = getClaudeStatus(conv, conversations);
        const { live, status: baseStatus } = claudeStatus; //what you can do with it ignores the draft, see withDraft
        const { status, label, detail } = withDraft(claudeStatus, drafts.withText.has(conv.id));
        return {
          id: conv.id,
          name: conv.name,
          type: "claude" as const,
          status: conv.archived ? "archived" as const : status,
          statusLabel: conv.archived ? statusLabels.archived : label,
          /** For "question": what Claude wants, in a few words. For "background": what the background tasks do. For
              "blocked" and "unblocked": the summaries of the blockers */
          statusDetail: conv.archived ? "" : detail,
          cwd: conv.cwd,
          started: conv.started,
          lastMessage: conv.lastMessage ?? conv.started,
          canStop: live.running && !conv.archived,
          /** It can move to another workspace: only while Claude Code doesn't run for it, see moveConversation */
          canMove: !conversations.isActive(conv.id),
          /** It has a question, needs input or has to be resumed: see dismissConversation */
          canDismiss: !conv.archived && dismissable.includes(baseStatus),
          /** What Claude asked at the end of its last turn, while the status is Has a question because of it (not
              for a proposed blocker): shown in a bar above the message box. "" otherwise */
          question: !conv.archived && baseStatus === "question" ? conv.question ?? "" : "",
          //Also while Claude works: the message goes to the running turn (see doc/conversations.md). Not when archived
          canSend: !conv.archived,
          /** When it was archived (ISO date), "" if it isn't. It is read-only then, see archiveConversation */
          archived: conv.archived ?? "",
          /** It is Done or Dismissed (also with a draft): see archiveConversation */
          canArchive: !conv.archived && archivable.includes(baseStatus),
          /** "" is Claude Code's default */
          /** The name follows Claude's title of the conversation */
          nameFromClaude: !conv.nameSetByUser,
          permissionMode: conv.permissionMode ?? "",
          /** "" is Claude Code's default */
          model: conv.model ?? "",
          /** A turn ended since you last looked at it */
          unread: Boolean(conv.unread),
          /** What it waits for (see blockers.ts), also those that are over (`handled`) */
          blockers: (conv.blockers ?? []).map(blocker => toBlockerRow(blocker, services.blockers))
        };
      }));
    },

    /** The chat items of a Claude conversation. What is streaming in is pushed separately (see push.ts), with the
        transcriptVersion that tells when to call this again */
    async getChat({ taskId, convId }: { taskId: string; convId: string }): Promise<{ convId: string; transcriptVersion: number; items: ChatItem[]; context: ContextStats | null; turns: TurnUsage[] }> {
      const state = await readState();
      const conv = getConversation(state, taskId, convId);
      const folders = await getConversationFolders(getTask(state, taskId), conv);
      const live = conversations.getLive(convId); //before reading the transcript: rather fetch once too often
      //All sessions the conversation was in: the ones summarized by /resume-after-summary stay in the chat, to scroll back to
      const sessions = await Promise.all(getConversationSessions(conv).map(async session => ({
        ...session,
        messages: await readTranscript(session.sessionId, conv.cwd),
        subagents: await readSubagentTranscripts(session.sessionId, conv.cwd)
      })));
      await loadModels();
      const items = sessionsToChatItems(sessions, new Set(live.requests.map(request => request.id)), folders);
      //The context is the current session's. The usage of each session's turns counts up from its own start
      const context = getContextStats(sessions.at(-1)!.messages, conv.contextWindow);
      const turns = sessions.flatMap(session => getTurnUsage(session.messages, session.subagents));
      //Show the prompt of a running turn until Claude has written it to the transcript
      const pending = live.running ? live.prompt : !items.length ? conv.prompt : "";
      if (pending) {
        //The summary a new session starts from (/resume-after-summary) is shown as a step, like the transcript's
        const summary = parseResumePrompt(pending);
        const item: ChatItem = summary !== null
          ? { key: "pending", role: "summary", html: renderSummaryStep(summary, getPendingStep(conv.summaryResumes?.at(-1), sessions), folders) }
          : { key: "pending", role: "user", html: renderUserText(pending) };
        if (items.findLast(found => found.role === item.role)?.html !== item.html)
          items.push(item);
      }
      return { convId, transcriptVersion: live.transcriptVersion, items, context, turns };
    },

    /** A file a chat message links to (see filelinks.ts), for the inline viewer: its lines, around `line` if it is
        long. Only files in the conversation's work folders */
    async getFileView({ taskId, convId, path: file, line }: { taskId: string; convId: string; path: string; line?: number }): Promise<FileView> {
      return await readFileView(await getChatFolders(taskId, convId), file, typeof line === "number" ? line : undefined);
    },

    /** The changes to a file a chat message links to: uncommitted, or else the last commit that changed it */
    async getFileDiff({ taskId, convId, path: file }: { taskId: string; convId: string; path: string }): Promise<FileDiff> {
      return await getFileDiff(await getChatFolders(taskId, convId), file);
    },

    /** A GitHub or GitLab link to a file a chat message links to, at the current commit. null if its repository has no
        remote */
    async getFileWebLink({ taskId, convId, path: file, line, endLine }: { taskId: string; convId: string; path: string; line?: number; endLine?: number }) {
      const num = (value: unknown) => typeof value === "number" && value > 0 ? value : undefined;
      return await getFileWebLink(await getChatFolders(taskId, convId), file, num(line), num(endLine));
    },

    /** Start a Claude conversation. `images` and `files` go along with the prompt; the prompt may be empty if there
        are any. The files are stored with the conversation, and their paths are added to the prompt.
        `draftId`: the draft for a new conversation it is started from. That draft is removed, and its files go to the
        conversation: their paths are added to the prompt, the images among them are sent along too */
    async startConversation(data: { taskId: string; prompt: string; images?: PromptImage[]; files?: PromptFile[]; name?: string; permissionMode?: string; model?: string; draftId?: string }) {
      using lock = await startLock();
      void lock;
      const images = checkPromptImages(data.images);
      const sentFiles = checkPromptFiles(data.files);
      let prompt = data.prompt;
      //Hooivork's own commands (see commands.ts) are for a conversation that has started
      const command = await findCommand(prompt);
      if (command?.command)
        throw new Error(`/${command.definition.name} is for a conversation that has started: send it to that conversation`);
      if (!prompt.trim() && !images.length && !sentFiles.length && !data.draftId)
        throw new Error("A conversation needs a prompt");
      checkPermissionMode(data.permissionMode);
      checkModel(data.model);
      const startState = await readState();
      //A draft for a new conversation has its conversation id already (see shared/links.ts), so links to it lead here.
      //Unless another conversation has it: eg. every task's draft from older versions had the same id
      const draftConvId = data.draftId ? conversationIdOfDraft(data.draftId) : "";
      const convId = draftConvId && !findConversation(startState, draftConvId) ? draftConvId : newConversationId();
      const { primary: startFolder, additional: folders } = await resolveTaskFolders(getTask(startState, data.taskId));
      //The files of the draft (attached by Claude) and the ones sent along now: one paragraph with all their paths
      const draftFiles = data.draftId ? await takeDraftFiles(data.taskId, data.draftId, convId) : [];
      const draftImages = draftFiles.length ? (await describeHandedOverFiles(draftFiles, images.length)).images : [];
      const stored = await savePromptFiles(data.taskId, convId, sentFiles);
      if (draftFiles.length || stored.length) {
        const described = describeSentFiles([...draftFiles, ...stored].map(file => file.path), draftImages.length > 0);
        prompt = prompt.trim() ? `${prompt}\n\n${described}` : described;
        images.push(...draftImages);
      }
      if (!prompt.trim() && !images.length)
        throw new Error("A conversation needs a prompt");
      const additional = withHandedOverFiles(data.taskId, convId, folders);
      await updateState(state => {
        const task = getTask(state, data.taskId);
        task.conversations.push({
          id: convId,
          sessionId: "",
          //Until Claude has a title for it, without a name of yours
          name: data.name?.trim() || `${task.title} #${task.conversations.length + 1}`,
          ...(data.name?.trim() ? { nameSetByUser: true } : {}),
          prompt,
          started: new Date().toISOString(),
          startFolder,
          cwd: startFolder,
          ...(data.permissionMode ? { permissionMode: data.permissionMode } : {}),
          ...(data.model ? { model: data.model } : {})
        });
        touchTask(task);
      });
      conversations.startTurn({ taskId: data.taskId, convId, sessionId: "", cwd: startFolder, additionalDirectories: additional, prompt, images, model: data.model ?? "", permissionMode: data.permissionMode ?? "" });
      return convId;
    },

    /** Fork a Claude conversation at one of your messages: a new conversation in the same task with the history
        before that message (a copy of the transcript, see the SDK's forkSession), and the message in its message
        box, to change and send again. The original stays as it is. Returns the new conversation's id */
    async forkConversation({ taskId, convId, messageId }: { taskId: string; convId: string; messageId: string }) {
      const conv = getConversation(await readState(), taskId, convId);
      if (isTerminal(conv) || !conv.sessionId)
        throw new Error("Only a Claude conversation that has started can be forked");
      const { text, previousId } = await findForkPoint(conv.sessionId, conv.cwd, messageId);
      const name = `${conv.name} (fork)`;
      //Forking from the first message: there is no history to copy, the fork starts a new session when you send
      const sessionId = previousId ? (await forkSession(conv.sessionId, { dir: conv.cwd, upToMessageId: previousId, title: name })).sessionId : "";

      const newConvId = newConversationId();
      await updateState(state => {
        const task = getTask(state, taskId);
        task.conversations.push({
          id: newConvId,
          sessionId,
          name,
          ...(conv.nameSetByUser ? { nameSetByUser: true } : {}),
          prompt: sessionId ? conv.prompt : "",
          started: new Date().toISOString(),
          startFolder: conv.startFolder,
          cwd: conv.cwd,
          ...(conv.permissionMode ? { permissionMode: conv.permissionMode } : {}),
          ...(conv.model ? { model: conv.model } : {})
        });
        touchTask(task);
      });
      await setConversationDraft(taskId, newConvId, text);
      return newConvId;
    },

    /** Start a terminal conversation: a bash shell in the task's primary folder */
    async startTerminal({ taskId }: { taskId: string }) {
      const convId = newConversationId();
      const startState = await readState();
      const startFolder = (await resolveTaskFolders(getTask(startState, taskId))).primary;
      await updateState(state => {
        const task = getTask(state, taskId);
        const shells = task.conversations.filter(isTerminal).length;
        task.conversations.push({
          id: convId,
          type: "terminal",
          sessionId: "",
          name: `${task.title} shell${shells ? ` #${shells + 1}` : ""}`,
          prompt: "",
          started: new Date().toISOString(),
          startFolder,
          cwd: startFolder
        });
        touchTask(task);
      });
      await terminals.open({ taskId, convId }, { cwd: startFolder });
      return convId;
    },

    /** Claude Code's commands and skills for the menu of the message box: in the folders of the conversation, or
        without one in those a new conversation of the workspace starts in. Hooivork's own commands aren't in it (the
        UI has them), nor the ones src/hooivork.yaml hides */
    async getSlashCommands({ taskId, convId }: { taskId: string; convId?: string }): Promise<SlashCommandInfo[]> {
      if (!services.slashCommands)
        return [];
      const state = await readState();
      if (convId) {
        const conv = getConversation(state, taskId, convId);
        if (isTerminal(conv))
          return [];
        return await services.slashCommands.get(conv.cwd, await getAdditionalFolders(taskId, convId, conv.cwd));
      }
      const { primary, additional } = await resolveTaskFolders(getTask(state, taskId));
      return await services.slashCommands.get(primary, additional);
    },

    /** Send a message to a Claude conversation, with images and other files. The files are stored with the
        conversation, and Claude gets their paths below the text */
    async sendMessage({ taskId, convId, text, images: sentImages, files: sentFiles }: { taskId: string; convId: string; text: string; images?: PromptImage[]; files?: PromptFile[] }) {
      const images = checkPromptImages(sentImages);
      const checkedFiles = checkPromptFiles(sentFiles);
      if (!text.trim() && !images.length && !checkedFiles.length)
        return;
      //One of Hooivork's own commands (see hooivork.yaml and commands.ts), eg. /blocked: it runs instead of the turn.
      //It may refuse the message right away
      const found = await findCommand(text);
      const command = found?.command?.({ args: found.args, images, files: checkedFiles, conversations }) ?? null;
      const conv = await updateState(state => {
        const found = getConversation(state, taskId, convId);
        if (isTerminal(found))
          throw new Error("Cannot send a message to a terminal");
        checkNotArchived(found);
        command?.check?.(found);
        delete found.unread;
        found.lastMessage = new Date().toISOString();
        touchTask(getTask(state, taskId));
        return found;
      });
      //A conversation stays in the folder it started in (Claude keeps its transcripts per folder), but gets the
      //task's other folders as they are now
      //Before the additional folders are determined: the folder with the files is one of them once it exists
      const files = await savePromptFiles(taskId, convId, checkedFiles);
      const additional = await getAdditionalFolders(taskId, convId, conv.cwd);
      //You take over: the resolved and stopped blockers are over. Before the turn starts: once it runs, the message
      //must go to Claude right away
      await handleBlockers(convId, false);
      const turn = { taskId, convId, sessionId: conv.sessionId, cwd: conv.cwd, additionalDirectories: additional, prompt: text, images, files, model: conv.model ?? "", permissionMode: conv.permissionMode ?? "" };
      try {
        if (command)
          await command.run(turn);
        else
          conversations.startTurn(turn);
      } catch (e) {
        await removeSentFiles(files); //eg. Claude is stopping: the message stays in the message box, with its files
        throw e;
      }
    },

    /** Change a conversation's name, or a Claude conversation's permission mode or model. A Claude Code that runs
        for it (a turn, or kept for background tasks) switches right away, otherwise the next turn starts with them.
        An empty name lets a Claude conversation follow Claude's title again. What's left out stays as it is */
    async updateConversation({ taskId, convId, name, permissionMode, model }: { taskId: string; convId: string; name?: string; permissionMode?: string; model?: string }) {
      const conv = getConversation(await readState(), taskId, convId);
      checkNotArchived(conv);
      if (name !== undefined && !name.trim() && isTerminal(conv))
        throw new Error("A terminal needs a name");
      if (isTerminal(conv) && (permissionMode !== undefined || model !== undefined))
        throw new Error("A terminal has no permission mode or model");
      checkPermissionMode(permissionMode);
      checkModel(model);
      //First the running Claude Code: if it refuses, nothing is stored. It may end up in another mode than asked
      const effectiveMode = await conversations.applySettings(convId, {
        ...(permissionMode !== undefined ? { permissionMode } : {}),
        ...(model !== undefined ? { model } : {})
      }) ?? permissionMode;
      await updateState(state => {
        const found = getConversation(state, taskId, convId);
        if (name?.trim()) {
          found.name = name.trim();
          found.nameSetByUser = true;
        } else if (name !== undefined) {
          delete found.nameSetByUser; //keeps its name until Claude has a title
        }
        if (effectiveMode !== undefined) {
          if (effectiveMode)
            found.permissionMode = effectiveMode;
          else
            delete found.permissionMode;
        }
        if (model !== undefined) {
          if (model)
            found.model = model;
          else
            delete found.model;
        }
      });
      if (name !== undefined && !name.trim())
        await conversations.followTitle(convId);
    },

    /** Answer a question Claude asked, or allow or deny a tool call that needs permission (see toolrequests.ts) */
    async answerRequest({ taskId, convId, requestId, ...answer }: { taskId: string; convId: string; requestId: string } & RequestAnswer) {
      checkNotArchived(getConversation(await readState(), taskId, convId)); //also checks that it exists in this task
      conversations.answerRequest(convId, String(requestId), { allow: answer.allow === true, answers: answer.answers, message: answer.message, always: answer.always === true });
    },

    /** Cancel a message sent while Claude works, that Claude hasn't read yet (one of `queued` in the live state).
        Returns its text, images and files, to put them back in the message box: the copies of the files that were
        stored with the conversation are deleted. Fails once Claude has read it */
    async cancelQueuedMessage({ taskId, convId, messageId }: { taskId: string; convId: string; messageId: string }) {
      checkNotArchived(getConversation(await readState(), taskId, convId)); //also checks that it exists in this task
      const { text, images, files } = await conversations.cancelQueued(convId, String(messageId));
      return { text, images, files: await takeBackSentFiles(files) };
    },

    /** Interrupt Claude's turn, or stop a terminal's shell (its log stays) */
    async stopConversation({ taskId, convId }: { taskId: string; convId: string }) {
      const conv = getConversation(await readState(), taskId, convId);
      checkNotArchived(conv);
      if (isTerminal(conv))
        terminals.kill({ taskId, convId });
      else
        conversations.interrupt(convId);
    },

    /** Dismiss what a Claude conversation wants from you: a question, a turn cut off by a restart to resume, or open
        questions and permission requests (that stops the turn). Its status becomes Dismissed */
    async dismissConversation({ taskId, convId }: { taskId: string; convId: string }) {
      const conv = getConversation(await readState(), taskId, convId);
      checkNotArchived(conv);
      if (isTerminal(conv) || !dismissable.includes(getClaudeStatus(conv, conversations).status))
        throw new Error("This conversation doesn't wait for you");
      //Resolved and stopped blockers are over, proposals are rejected
      await handleBlockers(convId, true);
      await conversations.dismiss(convId);
    },

    /** Archive a Claude conversation that is Done or Dismissed, or a terminal whose shell has ended. It is then
        read-only (nothing can be sent to it, its settings can't change, a terminal can't be resumed) and the UI hides
        it unless archived ones are shown. It no longer counts for the workspace's status, and isn't unread */
    async archiveConversation({ taskId, convId }: { taskId: string; convId: string }) {
      const conv = getConversation(await readState(), taskId, convId);
      if (conv.archived)
        return;
      if (!archivable.includes((await getConversationStatus(taskId, conv, services)).status))
        throw new Error(isTerminal(conv) ? "Only a terminal whose shell has ended can be archived" : "Only a conversation that is Done or Dismissed can be archived");
      await updateState(state => {
        const found = getConversation(state, taskId, convId);
        found.archived = new Date().toISOString();
        delete found.unread;
      });
    },

    /** Make an archived conversation or terminal normal again: it is Done, Dismissed or Shell ended as before */
    async unarchiveConversation({ taskId, convId }: { taskId: string; convId: string }) {
      await updateState(state => {
        delete getConversation(state, taskId, convId).archived;
      });
    },

    /** Continue a Claude conversation in macOS Terminal with `claude --resume` */
    async openConversationInTerminal({ taskId, convId }: { taskId: string; convId: string }) {
      const conv = getConversation(await readState(), taskId, convId);
      checkNotArchived(conv); //it would continue the conversation
      const command = getResumeCommand(conv, await getAdditionalFolders(taskId, convId, conv.cwd));
      if (!command)
        throw new Error("This conversation hasn't started yet");
      await openInTerminal(command);
    },

    /** Remove a conversation from the task. A Claude conversation's transcript stays in ~/.claude, its log in the
        task's folder is deleted. A terminal's shell is stopped and its log is deleted */
    async removeConversation({ taskId, convId }: { taskId: string; convId: string }) {
      const conv = getConversation(await readState(), taskId, convId);
      if (isTerminal(conv))
        await terminals.remove({ taskId, convId });
      else
        conversations.interrupt(convId);
      await updateState(state => {
        const task = getTask(state, taskId);
        task.conversations = task.conversations.filter(c => c.id !== convId);
        touchTask(task);
      });
      if (!isTerminal(conv)) {
        await removeChatLog(taskId, convId);
        await rm(getConversationFilesDir(taskId, convId), { recursive: true, force: true });
        await removeBlockerHistory(taskId, convId);
      }
      await removeDraft(taskId, convId);
    },

    /** Move a conversation or terminal to another task, with its log. Not while Claude Code runs for it or its shell
        runs: they work for the task they started in. It keeps its working folder (Claude keeps its transcripts per
        folder), and gets the new task's other folders from its next turn on */
    async moveConversation({ taskId, convId, targetTaskId }: { taskId: string; convId: string; targetTaskId: string }) {
      const state = await readState();
      const conv = getConversation(state, taskId, convId);
      getTask(state, targetTaskId);
      if (targetTaskId === taskId)
        return;
      if (isTerminal(conv) ? terminals.isRunning({ taskId, convId }) : conversations.isActive(convId))
        throw new Error(isTerminal(conv) ? "The shell of this terminal is running: stop it first" : "Claude is working on this conversation: stop it first");
      //The paths also check the ids
      const [from, to] = isTerminal(conv)
        ? [getTerminalDir(taskId, convId), getTerminalDir(targetTaskId, convId)]
        : [getConversationLogPath(taskId, convId), getConversationLogPath(targetTaskId, convId)];

      await updateState(newState => {
        const source = getTask(newState, taskId);
        const target = getTask(newState, targetTaskId);
        const moving = getConversation(newState, taskId, convId);
        source.conversations = source.conversations.filter(c => c !== moving);
        target.conversations.push(moving);
        touchTask(source);
        touchTask(target);
      });
      conversations.moveToTask(convId, targetTaskId);

      await mkdir(path.dirname(to), { recursive: true });
      try {
        await rm(to, { recursive: true, force: true });
        await rename(from, to);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") //no log yet
          throw e;
      }
      if (!isTerminal(conv)) { //and the files handed over with it, and the history of its blockers
        for (const dir of [getConversationFilesDir, getBlockersDir]) {
          const [dirFrom, dirTo] = [dir(taskId, convId), dir(targetTaskId, convId)];
          if (existsSync(dirFrom)) {
            await rm(dirTo, { recursive: true, force: true });
            await rename(dirFrom, dirTo);
          }
        }
      }
      await moveDraft(taskId, convId, targetTaskId);
      if (!isTerminal(conv)) //its header names the task
        await writeChatLog(targetTaskId, convId).catch((e: Error) => console.error(`Cannot write the log of conversation ${convId}: ${e.message}`));
    },

    /* Blockers (see blockers.ts). The conversation's blockers come with listConversations */

    /** Accept a blocker Claude proposed: it is checked from now on */
    async acceptBlocker({ taskId, convId, blockerId }: { taskId: string; convId: string; blockerId: string }) {
      checkNotArchived(getConversation(await readState(), taskId, convId));
      await acceptBlocker(taskId, convId, String(blockerId));
    },

    /** Remove a blocker with the history of its checks. Rejecting a proposal removes it too */
    async removeBlocker({ taskId, convId, blockerId }: { taskId: string; convId: string; blockerId: string }) {
      await removeBlocker(taskId, convId, String(blockerId));
    },

    /** Check a stopped blocker again, as often as at the start */
    async resumeBlocker({ taskId, convId, blockerId }: { taskId: string; convId: string; blockerId: string }) {
      checkNotArchived(getConversation(await readState(), taskId, convId));
      await resumeBlocker(taskId, convId, String(blockerId));
    },

    /** Change a blocker's summary, the instructions of its check or its intervals (minutes). What's left out stays */
    async updateBlocker({ taskId, convId, blockerId, summary, checkPrompt, intervalMinutes, maxIntervalMinutes }: { taskId: string; convId: string; blockerId: string; summary?: string; checkPrompt?: string; intervalMinutes?: number; maxIntervalMinutes?: number }) {
      await updateBlocker(taskId, convId, String(blockerId), {
        ...typeof summary === "string" ? { summary } : {},
        ...typeof checkPrompt === "string" ? { checkPrompt } : {},
        ...intervalMinutes !== undefined ? { intervalMinutes: Number(intervalMinutes) } : {},
        ...maxIntervalMinutes !== undefined ? { maxIntervalMinutes: Number(maxIntervalMinutes) } : {}
      });
    },

    /** Check a blocker now, outside its schedule. It runs in the background */
    async checkBlockerNow({ taskId, convId, blockerId }: { taskId: string; convId: string; blockerId: string }) {
      if (!services.blockers)
        throw new Error("Blockers aren't checked here");
      await services.blockers.checkNow(taskId, convId, String(blockerId));
    },

    /** The checks in a blocker's history, newest first, with their outcome, tokens and cost */
    async listBlockerChecks({ taskId, convId, blockerId }: { taskId: string; convId: string; blockerId: string }) {
      findBlocker(await readState(), taskId, convId, String(blockerId));
      return await listChecks(taskId, convId, String(blockerId));
    },

    /** One check of a blocker as chat items: its instructions, what it did, and its outcome */
    async getBlockerCheck({ taskId, convId, blockerId, checkId }: { taskId: string; convId: string; blockerId: string; checkId: string }): Promise<ChatItem[]> {
      findBlocker(await readState(), taskId, convId, String(blockerId));
      return await readCheck(taskId, convId, String(blockerId), String(checkId), await getChatFolders(taskId, convId));
    },

    /** The unsent texts in the task's message box, by conversation id, and the drafts for new conversations by their draft id ("new-<hex>"). See drafts.ts */
    async getDrafts({ taskId }: { taskId: string }): Promise<Drafts> {
      return await getDrafts(taskId);
    },

    /** Save (or with an empty text or null: remove) the draft for a conversation, or with a draft id ("new-<hex>") a draft for a new conversation */
    async saveDraft({ taskId, convId, draft }: { taskId: string; convId: string; draft: Draft | null }) {
      await saveDraft(taskId, convId, draft);
    },

    /** Throw away a draft for a new conversation, with the files attached to it */
    async discardDraft({ taskId, draftId }: { taskId: string; draftId: string }) {
      await discardDraft(taskId, draftId);
    },

    /** Remove a file attached to a draft for a new conversation */
    async removeDraftFile({ taskId, draftId, name }: { taskId: string; draftId: string; name: string }) {
      await removeDraftFile(taskId, draftId, name);
    },

    /** Claude's plan usage limits as last fetched (see usage.ts), null if not (yet) known. Every browser gets them
        pushed when they're fetched again */
    async getUsage(): Promise<UsageReport | null> {
      return services.usage?.current ?? null;
    },

    /** Fetch Claude's plan usage limits now, eg. when you open the usage popup */
    async refreshUsage(): Promise<UsageReport | null> {
      return await services.usage?.refresh() ?? null;
    },

    /** How Hooivork's own git checkout compares to its main branch (see updates.ts), null when it doesn't run from a
        checkout or it isn't known yet. Every browser gets it pushed when it changes */
    async getUpdateStatus(): Promise<UpdateStatus | null> {
      return services.updates?.current ?? null;
    },

    /** Look at Hooivork's own checkout again now (and fetch, unless that was done within the last minute), eg. when
        you open the update indicator's popup */
    async refreshUpdateStatus(): Promise<UpdateStatus | null> {
      return await services.updates?.refresh({ fetch: true }) ?? null;
    },

    /** The global settings (see settings.ts) */
    async getSettings(): Promise<Settings> {
      return await readSettings();
    },

    /** Change global settings. Every browser gets them pushed */
    async updateSettings(changes: Partial<Settings>): Promise<Settings> {
      return await updateSettings(changes);
    },

    /** The MCP servers of your Claude Code settings and their tools, to opt in to tools for blocker checks (the
        setting blockerTools). Starts the servers, so it may take some seconds. `refresh` asks again */
    async listMcpTools({ refresh = false }: { refresh?: boolean } = {}): Promise<McpServerTools[]> {
      if (!services.mcpTools)
        return [];
      return await services.mcpTools.get(refresh);
    },

    /** The MCP servers of a conversation and their tools, for the /mcp command. While Claude Code runs for the
        conversation they are asked from it, otherwise from one started for this in the conversation's folders.
        Without `convId`: those a new conversation of the workspace gets. `live`: asked from the running one. May take
        some seconds while servers connect. `refresh` asks again, also within the minute */
    async getMcpServers({ taskId, convId, refresh = false }: { taskId: string; convId?: string; refresh?: boolean }): Promise<{ servers: McpServerTools[]; live: boolean; folder: string }> {
      const { cwd, additional } = await getMcpFolders(taskId, convId);
      const status = convId ? conversations.getMcpServerStatus(convId) : null;
      if (status && services.mcpTools)
        return { servers: await services.mcpTools.getFromRunning(status), live: true, folder: cwd };
      return { servers: services.mcpTools ? await services.mcpTools.getInFolder(cwd, additional, refresh) : [], live: false, folder: cwd };
    },

    /** Start signing in to an MCP server of a conversation (or of a new one, without `convId`), from the /mcp
        dialog. `origin`: the address the browser reaches Hooivork at, so the provider can send it back there.
        Answers with the page to sign in on, and how the answer gets back (see mcpsignin.ts) */
    async startMcpSignIn({ taskId, convId, server, origin }: { taskId: string; convId?: string; server: string; origin?: string }): Promise<SignInStarted> {
      if (!services.mcpSignIns)
        throw new Error("Signing in to MCP servers isn't available");
      const { cwd, additional } = await getMcpFolders(taskId, convId);
      const redirectUri = origin ? getSignInRedirectUri(origin) : undefined;
      return await services.mcpSignIns.start({
        cwd, additionalDirectories: additional, server, redirectUri,
        onDone: name => {
          services.mcpTools?.forget();
          void conversations.reconnectMcpServer(name);
        }
      });
    },

    /** How a sign-in started with startMcpSignIn is going */
    async getMcpSignIn({ id }: { id: string }): Promise<SignInStatus> {
      if (!services.mcpSignIns)
        throw new Error("Signing in to MCP servers isn't available");
      return services.mcpSignIns.getStatus(id);
    },

    /** The address you ended up on after signing in, pasted in the /mcp dialog: when the provider sent the browser
        to localhost of the machine Hooivork runs on, which a browser elsewhere can't reach */
    async submitMcpSignInCallback({ id, callbackUrl }: { id: string; callbackUrl: string }) {
      if (!services.mcpSignIns)
        throw new Error("Signing in to MCP servers isn't available");
      await services.mcpSignIns.submitCallback(callbackUrl, id);
    },

    /** Stop a sign-in started with startMcpSignIn */
    async cancelMcpSignIn({ id }: { id: string }) {
      services.mcpSignIns?.cancel(id);
    },

    /** The addresses the backend listens on: the one of config.yml, and the state of each extra listener (the
        `listeners` setting), once its last change has been applied */
    async getListeners(): Promise<{ main: Listener | null; listeners: ListenerStatus[] }> {
      const { main = null, listeners } = services.listeners ?? {};
      return { main, listeners: listeners ? await listeners.getStatus() : [] };
    },

    /** Try the extra listeners that failed again (eg. once the network they're on is up) */
    async retryListeners(): Promise<ListenerStatus[]> {
      if (!services.listeners)
        return [];
      await services.listeners.listeners.apply((await readSettings()).listeners);
      return await services.listeners.listeners.getStatus();
    }
  };
}

export type API = ReturnType<typeof createAPI>;
