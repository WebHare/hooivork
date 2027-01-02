/* The API for the browser UI. Every function here is callable as POST /api/<name> with its parameter as JSON body
   (see main.ts), and typed on the client through the API type (see client/api.ts).

   The API is request/response only. What changes by itself (streaming text, "something changed")
   is pushed over the WebSocket, see push.ts. */

import { mkdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { permissionModes } from "../shared/conversations.ts";
import { removeChatLog, writeChatLog } from "./chatlog.ts";
import { findForkPoint, getContextTokens, readSubagentTranscripts, readWholeTranscript, renderSummaryStep, sessionsToChatItems, userTextItems, type ChatItem } from "./chatmodel.ts";
import { getConversationSessions, parseResumePrompt, type SummaryResume } from "./summaryresume.ts";
import { findCommand } from "./commands.ts";
import type { SlashCommandSource } from "./slashcommands.ts";
import { mcpActions, type McpAction, type McpServerTools, type McpToolSource } from "./mcptools.ts";
import { callbackPath as signInCallbackPath, type McpSignIns, type SignInStarted, type SignInStatus } from "./mcpsignin.ts";
import type { SlashCommandInfo } from "../shared/commands.ts";
import type { SummaryStep, TranscriptMessage } from "./chatmodel.ts";
import { getContextStats, type ContextStats } from "./contextstats.ts";
import { loadModels } from "./models.ts";
import { getTurnUsage, type TurnUsage } from "./turnusage.ts";
import { sinceCompaction } from "./compaction.ts";
import { checkClaude, findClaudeExecutable, getAuthStatus, getDefaultConfigDir, openInTerminal, shellQuote, type AuthStatus } from "./claude.ts";
import { findAccountOfConfigDir, forkSession, getAccountConfigDir, getWorkspaceConfigDir, resolveConfigDir } from "./accounts.ts";
import { randomBytes } from "node:crypto";
import { checkPromptImages } from "./imagetool.ts";
import type { PromptImage } from "../shared/images.ts";
import type { PromptFile } from "../shared/files.ts";
import { checkPromptFiles, describeSentFiles, removeSentFiles, savePromptFiles, takeBackSentFiles, type CheckedFile } from "./promptfiles.ts";
import { copyInboxMessages, dismissInboxMessage, dropInboxMessages, dropWorkspaceInboxMessages, editInboxMessage, formatConversationMessage, formatSenderNote, getInbox, getInboxSummary, getOutgoingInboxMessages, markInboxMessagesSent, resolveNewerInboxMessage, retargetInboxMessages, returnInboxMessages, setInboxMessageAttached, setInboxMessageEditing, splitAddedBlocks, takeSenderNotes, untellSenderNotes, type OutgoingInboxMessage } from "./inbox.ts";
import type { SentFile } from "../shared/files.ts";
import { getBaseUrl, getBlockersDir, getConversationBrowserDir, getConversationFilesDir, getConversationLogPath, getWorkspaceDir, isValidNewDraftId } from "./config.ts";
import { getConversationFolders, getFileDiff, getFileWebLink, readFileView, revealFile, type FileDiff, type FileView } from "./filelinks.ts";
import type { ConversationRunner } from "./conversations.ts";
import { getLoadedPlugins, getSettingsAction, getWorkFolderType, getWorkFolderTypes, getWorkspaceAction, listPlugins, updatePlugin, type WorkspaceContext } from "./plugins.ts";
import { readSettings, updateSettings, type Settings } from "./settings.ts";
import { defaultAccountId, defaultAccountTitle, getAccountError, lastUsed, type ClaudeAccount, type Listener, type NetworkAddress } from "../shared/settings.ts";
import { expandMacro, findMacro } from "../shared/macros.ts";
import { getNetworkAddresses, type ListenerStatus, type Listeners } from "./listeners.ts";
import type { Devices } from "./devices.ts";
import type { KeepAwake } from "./keepawake.ts";
import type { PairedDevice, PairingRequest, PairingStart } from "../shared/devices.ts";
import { expectedExtension, prepareExtension } from "./vscodeextension.ts";
import { conversationIdOfDraft, conversationUrl, draftIdOfConversation } from "../shared/links.ts";
import { describeWorkFolder, findConversation, findConversationWorkspace, getConversation, getWorkspace, newConversationId, newWorkspaceId, readState, resolveWorkspaceFolders, resolveWorkFolder, touchWorkspace, updateState, type Blocker, type Conversation, type HooivorkState, type Workspace, type WorkFolder } from "./state.ts";
import type { AccountUsage } from "./usage.ts";
import type { UsageReport } from "../shared/usage.ts";
import type { UpdateMonitor } from "./updates.ts";
import type { UpdateStatus } from "../shared/updates.ts";
import { addNewConversationDraft, describeHandedOverFiles, discardDraft, getDrafts, getDraftSummary, moveDraft, removeDraft, removeDraftFile, saveDraft, setConversationDraft, takeDraft, type Draft, type Drafts } from "./drafts.ts";
import { existsSync } from "node:fs";
import { applyListOrder, conversationDefaultOrder, getListOrder, resetListOrder, workspaceDefaultOrder } from "./order.ts";
import { getAbout } from "./about.ts";
import { dismissRestartRequest, getRestartRequest, restartBackend } from "./restart.ts";
import { resumeCutOffPrompt, type CutOffTurn, type RestartImpact } from "../shared/restart.ts";
import { addWorkLocation, removeWorkLocation } from "./worklocations.ts";
import { listFolders } from "./folders.ts";
import { getChangedFileDiff, getChangedFiles, getCommitList } from "./git.ts";
import type { RequestAnswer } from "./toolrequests.ts";
import { browsers } from "./browser.ts";
import type { BrowserState } from "../shared/browser.ts";
import { archivable, archiveConversation, dismissable, getClaudeStatus, isWaiting, statusLabels, unarchiveConversation, withDraft, type StatusKey } from "./convstatus.ts";
import { getLeftNote, markLeftTold, openLeftItems, setLeftOutcome, untellLeft, type LeftOutcome } from "./leftforuser.ts";
import { deriveTasks, type ClaudeTask } from "./claudetasks.ts";
import { acceptBlocker, findBlocker, getContinueMessage, handleBlockers, listChecks, readCheck, removeBlocker, removeBlockerHistory, resumeBlocker, updateBlocker, type BlockerRunner } from "./blockers.ts";


export type { StatusKey };

export interface Services {
  conversations: ConversationRunner;
  /** Checks the blockers. Not in most tests */
  blockers?: BlockerRunner;
  /** Claude's plan usage limits of each account, for the usage meter. Not in the tests: it would start the real
      Claude Code */
  usage?: AccountUsage;
  /** The update status of Hooivork's own checkout, for the update indicator. Not in the tests */
  updates?: UpdateMonitor;
  /** Claude Code's commands and skills, for the menu of the message box. Not in most tests: it would start the real
      Claude Code */
  slashCommands?: SlashCommandSource;
  /** Lists the MCP tools for Settings > Blockers. Not in most tests */
  mcpTools?: McpToolSource;
  /** Signs in to MCP servers, for the MCP servers settings. Not in most tests */
  mcpSignIns?: McpSignIns;
  /** The address of config.yml, and the extra listeners (see listeners.ts). Set by main.ts; not in the tests */
  listeners?: { main: Listener; listeners: Listeners };
  /** The paired devices (see devices.ts). Not in most tests */
  devices?: Devices;
  /** Keeps the computer awake while devices are paired (see keepawake.ts). Set by main.ts; not in the tests */
  keepAwake?: KeepAwake;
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


/** An archived workspace is read-only, and so is everything in it, and an archived conversation is read-only
    too: refuse what would change it or continue it (see archiveWorkspace and archiveConversation) */
/** The ids of a new order of a list (see order.ts), if they are a list of strings or null */
function checkIds(ids: unknown): asserts ids is string[] | null {
  if (ids !== null && !(Array.isArray(ids) && ids.every(id => typeof id === "string")))
    throw new Error("ids must be a list of ids, or null");
}

function checkNotArchived(workspace: Workspace, conv?: Conversation) {
  if (workspace.archived)
    throw new Error("This workspace is archived: unarchive it first");
  if (conv?.archived)
    throw new Error("This conversation is archived: unarchive it first");
}

/** The conversation, if it can be changed: it exists in the workspace, and neither it nor the workspace is archived */
function getChangeableConversation(state: HooivorkState, workspaceId: string, convId: string): Conversation {
  const conv = getConversation(state, workspaceId, convId);
  checkNotArchived(getWorkspace(state, workspaceId), conv);
  return conv;
}

/** Why a workspace can't be archived, "" if it can. Like a conversation, it must be done with: each of its conversations
    is Done or Dismissed (`statuses`, without drafts), and no drafts for new
    conversations may wait */
function getArchiveProblem(newDrafts: number, statuses: StatusKey[]): string {
  if (newDrafts)
    return "Not archived: it has drafts for new conversations. Send or discard them first";
  if (!statuses.every(status => archivable.includes(status)))
    return "Only a workspace whose conversations are all Done or Dismissed can be archived";
  return "";
}

/** A workspace's status is the most urgent one of its conversations, in this order. An unread one counts
    as unread, unless it has to be resumed, needs input, has a question or is working. A dismissed one counts as done */
/* "draft": the workspace has drafts for new conversations. Below what waits for you and what Claude is working on:
   it's yours to finish, but doesn't count as waiting */
const workspaceStatusOrder: StatusKey[] = ["resume", "input", "question", "unblocked", "message", "unread", "working", "draft", "background", "blocked", "error", "done", "new"];
const workspaceStatusLabels: Partial<Record<StatusKey, string>> = { working: "Working" };


function rankStatus(status: StatusKey, unread: boolean) {
  if (status === "dismissed")
    status = "done";
  return workspaceStatusOrder.indexOf(unread && !["resume", "input", "question", "unblocked", "message", "working"].includes(status) ? "unread" : status);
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

/** What a plugin gets to work with for a workspace (see WorkspaceContext in plugins.ts). Its dataDir isn't created */
async function getWorkspaceContext(workspace: Workspace, plugin: string): Promise<WorkspaceContext> {
  const folders: string[] = [];
  for (const folder of workspace.folders) {
    try {
      const resolved = await resolveWorkFolder(folder);
      if (!folders.includes(resolved))
        folders.push(resolved);
    } catch {
      //left out: the workspace's dialog shows the error
    }
  }
  return { workspaceId: workspace.id, title: workspace.title, folders, dataDir: path.join(getWorkspaceDir(workspace.id), plugin) };
}

/** Tell the plugins that follow workspaces that a workspace's properties changed. Their errors don't undo the change */
async function notifyWorkspaceChanged(workspaceId: string) {
  const following = getLoadedPlugins().filter(plugin => plugin.workspaceChanged);
  if (!following.length)
    return;
  const workspace = getWorkspace(await readState(), workspaceId);
  for (const plugin of following) {
    try {
      await plugin.workspaceChanged!(await getWorkspaceContext(workspace, plugin.name));
    } catch (e) {
      console.error(`Plugin '${plugin.name}' failed to follow the change of workspace '${workspace.title}': ${(e as Error).message}`);
    }
  }
}

/** Check the folders for a workspace: at least one, each valid, none twice */
function checkWorkspaceFolders(folders: WorkFolder[]): WorkFolder[] {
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

/** Call prepare() of the folders that the workspace doesn't have yet (see WorkFolderType.prepare) */
async function prepareWorkFolders(folders: WorkFolder[], existing: WorkFolder[]) {
  for (const folder of folders) {
    if (!existing.some(f => isSameFolder(f, folder)))
      await getWorkFolderType(folder.type).prepare?.(folder.value);
  }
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

/** The folders Claude Code runs in for a conversation's MCP servers (/mcp): its folder and the workspace's other folders.
    Without `convId`: those a new conversation of the workspace starts in */
async function getMcpFolders(workspaceId?: string, convId?: string): Promise<{ cwd: string; additional: string[]; configDir: string | undefined }> {
  if (!workspaceId) //none selected: your home folder, with the default account
    return { cwd: os.homedir(), additional: [], configDir: undefined };
  const state = await readState();
  if (!convId) {
    const workspace = getWorkspace(state, workspaceId);
    const { primary, additional } = await resolveWorkspaceFolders(workspace);
    return { cwd: primary, additional, configDir: await getWorkspaceConfigDir(workspace) };
  }
  const conv = getConversation(state, workspaceId, convId);
  return { cwd: conv.cwd, additional: await getAdditionalFolders(workspaceId, convId, conv.cwd), configDir: conv.claudeConfigDir };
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

/** The folders of the workspace that a conversation running in `cwd` gets as additional directories: all of them (the
    primary one too, if the conversation started elsewhere) except `cwd`. Folders that can't be resolved are left out */
async function getAdditionalFolders(workspaceId: string, convId: string, cwd: string): Promise<string[]> {
  const workspace = getWorkspace(await readState(), workspaceId);
  const folders: string[] = withHandedOverFiles(workspaceId, convId, []);
  for (const folder of workspace.folders) {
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
async function getChatFolders(workspaceId: string, convId: string) {
  const state = await readState();
  return await getConversationFolders(getWorkspace(state, workspaceId), getConversation(state, workspaceId, convId));
}

/** The folders, and the folder with the files handed over with the conversation if it has one (see takeDraft in
    drafts.ts): Claude may read those without asking, like the workspace's folders */
function withHandedOverFiles(workspaceId: string, convId: string, folders: string[]) {
  const files = getConversationFilesDir(workspaceId, convId);
  return existsSync(files) ? [...folders, files] : folders;
}

/** Check the account chosen for a workspace: "" (the default account) or the id of one in the settings */
async function checkAccount(account: string | undefined): Promise<string> {
  if (account === undefined || account === defaultAccountId)
    return defaultAccountId;
  if (typeof account !== "string" || !(await readSettings()).accounts.some(a => a.id === account))
    throw new Error("Unknown Claude account");
  return account;
}

/** Check an account's title and folder for addAccount and updateAccount: the folder may not be another account's
    (the default one's included). Returns them as stored */
async function checkAccountFields(id: string, title: string, configDir: string): Promise<ClaudeAccount> {
  const account: ClaudeAccount = { id, title: typeof title === "string" ? title.trim() : title, configDir: typeof configDir === "string" ? configDir.trim().replace(/(.)\/+$/, "$1") : configDir };
  const problem = getAccountError(account);
  if (problem)
    throw new Error(problem);
  const resolved = resolveConfigDir(account.configDir);
  if (resolved === getDefaultConfigDir())
    throw new Error(`${account.configDir} is the folder of the default account`);
  const other = (await readSettings()).accounts.find(a => a.id !== id && resolveConfigDir(a.configDir) === resolved);
  if (other)
    throw new Error(`${account.configDir} is the folder of account '${other.title}' already`);
  return account;
}

/** A path with ~ for the home folder */
function withTilde(folder: string) {
  const home = os.homedir();
  return folder === home || folder.startsWith(home + "/") ? "~" + folder.slice(home.length) : folder;
}

/** An account for the Accounts page of the settings and the account selector of a workspace */
export interface AccountInfo {
  /** "" for the default account */
  id: string;
  title: string;
  /** As entered (for an account in the settings), eg. "~/.claude-work" */
  configDir: string;
  /** The folder as an absolute path, with ~ for the home folder */
  path: string;
  /** How many workspaces use it */
  workspaces: number;
  /** What Claude Code reports about its login. Null if it couldn't be asked: see statusError */
  status: AuthStatus | null;
  statusError: string;
}

/** The files to store with a message: the user's own (`files`), then those of the messages from other conversations
    that go along with it */
function withOutgoingFiles(files: CheckedFile[], outgoing: OutgoingInboxMessage[]): CheckedFile[] {
  return [...files, ...outgoing.flatMap(message => message.files)];
}

/** The text Claude gets: the user's own `text`, then each message from another conversation that goes along with it
    (in a block that says where it comes from, see formatConversationMessage), then the notes (see formatSenderNote
    and getLeftNote).
    `stored`: the files as storePromptFiles stored them, the user's own first (`ownFiles` of them), then those of the
    messages in their order: the names they got */
function composeMessage(state: HooivorkState, text: string, outgoing: OutgoingInboxMessage[], stored: SentFile[], ownFiles: number, ...notes: string[]) {
  let next = ownFiles;
  const blocks = outgoing.map(({ message, edited, text: messageText, files }) => {
    const fileNames = stored.slice(next, next += files.length).map(file => file.name);
    const workspace = state.workspaces.find(w => w.id === message.from.workspaceId);
    const name = findConversation(state, message.from.convId)?.name || message.from.name;
    return formatConversationMessage({
      source: { ...message.from, name },
      workspaceTitle: workspace?.title ?? "",
      link: conversationUrl(getBaseUrl(), { workspaceId: message.from.workspaceId, convId: message.from.convId }),
      text: messageText, edited, fileNames
    });
  });
  return [text.trim() ? text : "", ...blocks, ...notes].filter(Boolean).join("\n\n");
}

/** Whether Claude Code takes a message as a command: `/<name>`, maybe with arguments. Not a path, eg. /etc/hosts */
function isSlashCommand(text: string) {
  return /^\s*\/[\w:.-]+(\s|$)/.test(text);
}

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
  const { conversations } = services;
  /** The rows of the conversation list for a workspace */
  async function listConversationsIn(workspace: Workspace) {
    const settings = await readSettings();
    const drafts = await getDraftSummary(workspace.id);
    const inbox = await getInboxSummary();
    //In the order of the list (see order.ts)
    return await Promise.all(getListOrder(workspace.conversations, conversationDefaultOrder).map(async conv => {
      //An archived workspace makes everything in it read-only, like an archived conversation
      const archivedSince = conv.archived || workspace.archived || "";
      const claudeStatus = getClaudeStatus(conv, conversations, inbox);
      const { live, status: baseStatus } = claudeStatus; //what you can do with it ignores the draft, see withDraft
      const { status, label, detail } = withDraft(claudeStatus, drafts.withText.has(conv.id));
      return {
        id: conv.id,
        name: conv.name,
        status: archivedSince ? "archived" as const : status,
        statusLabel: archivedSince ? statusLabels.archived : label,
        /** For "question": what Claude wants, in a few words. For "background": what the background tasks do. For
            "blocked" and "unblocked": the summaries of the blockers */
        statusDetail: archivedSince ? "" : detail,
        cwd: conv.cwd,
        started: conv.started,
        lastMessage: conv.lastMessage ?? conv.started,
        canStop: live.running && !archivedSince,
        /** It can move to another workspace: only while Claude Code doesn't run for it, see moveConversation */
        canMove: !conversations.isActive(conv.id) && !workspace.archived,
        /** It has a question, needs input or has to be resumed: see dismissConversation */
        canDismiss: !archivedSince && dismissable.includes(baseStatus),
        /** What Claude asked at the end of its last turn, while the status is Has a question because of it (not
            for a proposed blocker): shown in a bar above the message box. "" otherwise */
        question: !archivedSince && baseStatus === "question" ? conv.question ?? "" : "",
        //Also while Claude works: the message goes to the running turn (see doc/conversations.md). Not when archived
        canSend: !archivedSince,
        /** When it was archived (ISO date), "" if it isn't. It is read-only then, see archiveConversation */
        archived: archivedSince,
        /** The workspace is archived (see archiveWorkspace): the conversation can't be unarchived by itself */
        workspaceArchived: Boolean(workspace.archived),
        /** It is Done or Dismissed (also with a draft): see archiveConversation */
        canArchive: !archivedSince && archivable.includes(baseStatus),
        /** "" is Claude Code's default */
        /** The name follows Claude's title of the conversation */
        nameFromClaude: !conv.nameSetByUser,
        permissionMode: conv.permissionMode ?? "",
        /** "" is Claude Code's default */
        model: conv.model ?? "",
        /** The id of the Claude account it runs with ("" for the default account), null when its folder isn't one
            of the accounts (anymore) */
        account: findAccountOfConfigDir(settings, conv.claudeConfigDir)?.id ?? null,
        /** A turn ended since you last looked at it */
        unread: Boolean(conv.unread),
        /** You put the workspace's conversations in an order of your own (see setConversationOrder) */
        ordered: conv.position !== undefined,
        /** What it waits for (see blockers.ts), also those that are over (`handled`) */
        blockers: (conv.blockers ?? []).map(blocker => toBlockerRow(blocker, services.blockers)),
        /** The steps Claude left for you (see leftforuser.ts), also those you did or ignored (`outcome`). They
            don't change the status */
        leftForUser: (conv.leftForUser ?? []).map(item => ({ id: item.id, text: item.text, added: item.added, outcome: item.outcome ?? "" as const, handled: item.handled ?? "" }))
      };
    }));
  }

  const api = {
    async listWorkspaces() {
      const state = await readState();
      const inbox = await getInboxSummary();
      //In the order of the list (see order.ts)
      return await Promise.all(getListOrder(state.workspaces, workspaceDefaultOrder).map(async workspace => {
        //Archived conversations are done with, and so is an archived workspace: they don't count
        const active = workspace.archived ? [] : workspace.conversations.filter(conv => !conv.archived);
        const drafts = await getDraftSummary(workspace.id);
        const plain = active.map(conv => getClaudeStatus(conv, conversations, inbox));
        const statuses = plain.map((s, idx) => withDraft(s, drafts.withText.has(active[idx].id)));
        const working = statuses.filter(s => s.status === "working").length;
        const unread = active.filter(conv => conv.unread).length;
        const waiting = active.filter((conv, idx) => isWaiting(statuses[idx].status, Boolean(conv.unread))).length;
        const ranks = active.map((conv, idx) => rankStatus(statuses[idx].status, Boolean(conv.unread)));
        if (drafts.newDrafts && !workspace.archived)
          ranks.push(workspaceStatusOrder.indexOf("draft"));
        const best = Math.min(...ranks);
        const status: StatusKey | "" = workspace.archived ? "archived" : workspaceStatusOrder[best] ?? "";
        /** For a blocked or unblocked workspace: the summaries of the blockers, of the conversations with that status.
            With waiting messages: where they come from */
        const statusDetail = status === "blocked" || status === "unblocked" || status === "message"
          ? statuses.filter(s => s.status === status).map(s => s.detail).filter(Boolean).join("; ")
          : "";
        return {
          id: workspace.id,
          title: workspace.title,
          /** The workspace's primary folder, and how many others it has */
          folder: workspace.folders[0] ? describeWorkFolder(workspace.folders[0]) : "",
          otherFolders: Math.max(workspace.folders.length - 1, 0),
          /** The id of its Claude account, "" for the default one */
          account: workspace.account ?? defaultAccountId,
          started: workspace.started,
          updated: workspace.updated,
          conversations: workspace.conversations.length,
          working,
          unread,
          /** The number of conversations that wait for you (see isWaiting) */
          waiting,
          /** The number of open steps Claude left for you in its conversations (see leftforuser.ts). They don't
              count as waiting */
          leftForUser: active.reduce((sum, conv) => sum + openLeftItems(conv).length, 0),
          /** The most urgent status of its conversations, "" if it has none */
          status,
          statusLabel: status ? workspaceStatusLabels[status] ?? statusLabels[status] : "",
          statusDetail,
          /** When it was archived (ISO date), "" if it isn't: it is read-only then, see archiveWorkspace */
          archived: workspace.archived ?? "",
          /** It can be archived: see getArchiveProblem */
          canArchive: !workspace.archived && getArchiveProblem(drafts.newDrafts, plain.map(s => s.status)) === "",
          /** You put the workspaces in an order of your own (see setWorkspaceOrder) */
          ordered: workspace.position !== undefined
        };
      }));
    },

    /** The ways to choose a working folder, for the workspace dialog */
    async getWorkFolderTypes() {
      return await Promise.all(getWorkFolderTypes().map(async type => {
        let options: Array<{ value: string; title: string }> = [];
        let error = "";
        try {
          options = await type.getOptions?.() ?? [];
        } catch (e) {
          error = (e as Error).message;
        }
        return { type: type.type, title: type.title, group: type.group?.id ?? "", groupTitle: type.group?.title ?? "", input: type.input, valueTitle: type.valueTitle ?? "", options, error };
      }));
    },

    /** The build of the VS Code extension that goes with this backend: the extension compares its own with it to see
        whether it is out of date. See "Keeping it up to date" in doc/vscode-extension.md */
    async getExtensionInfo() {
      return expectedExtension();
    },

    /** The packaged VS Code extension to update it from, with its build. In a checkout it is built first if it is
        older than the sources (npm run build:vsix), which can take a minute */
    async prepareExtension() {
      return await prepareExtension();
    },

    /** About Hooivork, for the About page of the Settings dialog */
    async getAbout() {
      return getAbout();
    },

    /** For the welcome page shown while there are no workspaces (see doc/ui.md): the user's home folder, and
        whether Claude conversations look like they can start. Starts Claude Code to ask whether it is logged in */
    async getWelcome() {
      return { homeFolder: os.homedir(), claude: await checkClaude() };
    },

    /** Restart the backend: cuts off running Claude turns, like stopping and starting it by hand.
        Only when it runs under its launcher (see restart.ts). Answers before it stops */
    async restartBackend() {
      await restartBackend();
    },

    /** What a restart would cut off now: the conversations with a running turn or background task */
    async getRestartImpact(): Promise<RestartImpact> {
      const impact: RestartImpact = { conversations: [] };
      const inbox = await getInboxSummary();
      for (const workspace of (await readState()).workspaces)
        for (const conv of workspace.conversations)
          //A running turn (also one that waits for an answer), or a background task that outlived its turn
          if (conversations.getLive(conv.id).running || getClaudeStatus(conv, conversations, inbox).status === "background")
            impact.conversations.push({ workspaceId: workspace.id, convId: conv.id, name: conv.name, workspaceTitle: workspace.title });
      return impact;
    },

    /** The conversations whose turn was cut off when the backend stopped (Resume - Working, Resume - Needed input),
        for the question whether to resume them. Not the ones that question was answered for with Ignore, and not
        the turns that had failed already (Resume - Error) */
    async getCutOffTurns(): Promise<CutOffTurn[]> {
      const turns: CutOffTurn[] = [];
      const inbox = await getInboxSummary();
      for (const workspace of (await readState()).workspaces)
        if (!workspace.archived)
          for (const conv of workspace.conversations)
            if (!conv.archived && !conv.resumeIgnored && conv.turnState !== "error" && getClaudeStatus(conv, conversations, inbox).status === "resume")
              turns.push({ workspaceId: workspace.id, convId: conv.id, name: conv.name, workspaceTitle: workspace.title });
      return turns;
    },

    /** Answer the question whether to resume the turns that were cut off, for the conversations it is still open
        for. `resume`: tell Claude in each of them to go on. Otherwise they stay as they are (status Resume), and
        the question isn't asked for them again */
    async answerCutOffTurns({ resume }: { resume: boolean }) {
      const turns = await api.getCutOffTurns();
      if (!resume) {
        await updateState(state => {
          for (const turn of turns) {
            const conv = findConversation(state, turn.convId);
            if (conv?.turnState)
              conv.resumeIgnored = true;
          }
        });
        return;
      }
      const results = await Promise.allSettled(turns.map(turn => api.sendMessage({ workspaceId: turn.workspaceId, convId: turn.convId, text: resumeCutOffPrompt })));
      const failed = results.flatMap((result, idx) => result.status === "rejected" ? [`'${turns[idx].name || "Untitled"}': ${(result.reason as Error).message}`] : []);
      if (failed.length)
        throw new Error(`Couldn't resume ${failed.join("; ")}`);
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

    /** Run a workspace action of a plugin (see getWorkspaceActions) for a workspace */
    async runWorkspaceAction({ workspaceId, actionId }: { workspaceId: string; actionId: string }) {
      const { plugin, action } = getWorkspaceAction(actionId);
      const context = await getWorkspaceContext(getWorkspace(await readState(), workspaceId), plugin);
      await mkdir(context.dataDir, { recursive: true });
      await action.run(context);
    },

    /** The folders of a workspace, for the folder list: its folders and the work locations of a conversation (see
        folders.ts) */
    async listFolders({ workspaceId, convId }: { workspaceId: string; convId?: string }) {
      return await listFolders(workspaceId, convId);
    },

    /** The commits of a folder since it left origin/main (see git.ts) and whether it has unstaged and staged changes */
    async getCommitList({ workspaceId, folder }: { workspaceId: string; folder: string }) {
      return await getCommitList(workspaceId, folder);
    },

    /** The changed files of one source of a folder: "unstaged", "staged" or the id of a commit (see git.ts) */
    async getChangedFiles({ workspaceId, folder, source }: { workspaceId: string; folder: string; source: string }) {
      return await getChangedFiles(workspaceId, folder, source);
    },

    /** The diff of one of those changed files. With the `version` of the last diff the caller got, the diff is null
        when the file hasn't changed since (see git.ts) */
    async getChangedFileDiff({ workspaceId, folder, file, source, version }: { workspaceId: string; folder: string; file: string; source: string; version?: string }) {
      return await getChangedFileDiff(workspaceId, folder, file, source, version ?? "");
    },

    async getWorkspace({ workspaceId }: { workspaceId: string }) {
      const workspace = getWorkspace(await readState(), workspaceId);
      /** Where its conversations start: the primary folder */
      let workFolderPath = "";
      let workFolderError = "";
      /** The other folders, which Claude also gets */
      let additionalFolders: string[] = [];
      let additionalFolderErrors: string[] = [];
      try {
        const folders = await resolveWorkspaceFolders(workspace);
        workFolderPath = folders.primary;
        additionalFolders = folders.additional;
        additionalFolderErrors = folders.errors;
      } catch (e) {
        workFolderError = (e as Error).message;
      }
      return {
        id: workspace.id, title: workspace.title, started: workspace.started, updated: workspace.updated,
        /** The id of the Claude account its new conversations run with, "" for the default account */
        account: workspace.account ?? defaultAccountId,
        /** All its folders, the primary one first */
        folders: await describeFolders(workspace.folders),
        workFolderPath, workFolderError, additionalFolders, additionalFolderErrors
      };
    },

    /** Where a link to a workspace or conversation (see shared/links.ts) leads: the workspace and conversation to
        select, and `problem` when that isn't exactly what the link says. A conversation that moved to another
        workspace is found there. A draft for a new conversation that will become it (see shared/links.ts) is found
        too: convId is then the draft's id. A conversation that doesn't exist leaves only its workspace (convId ""),
        an unknown workspace leaves nothing (workspaceId ""). `archived`: the conversation is archived (it opens read-only) */
    async resolveConversationLink({ workspaceId, convId }: { workspaceId: string; convId?: string }) {
      const state = await readState();
      const workspace = state.workspaces.find(t => t.id === workspaceId);
      if (convId) {
        const owner = workspace?.conversations.some(c => c.id === convId) ? workspace : findConversationWorkspace(state, convId);
        const conv = owner?.conversations.find(c => c.id === convId);
        if (owner && conv)
          return { workspaceId: owner.id, convId, archived: Boolean(conv.archived), problem: "" };
        const draftId = draftIdOfConversation(convId);
        if (workspace && isValidNewDraftId(draftId) && Object.hasOwn(await getDrafts(workspace.id), draftId))
          return { workspaceId, convId: draftId, archived: false, problem: "" };
        if (workspace)
          return { workspaceId, convId: "", archived: false, problem: `The conversation of this link (${convId}) no longer exists in workspace '${workspace.title}', nor a draft for it` };
      } else if (workspace)
        return { workspaceId, convId: "", archived: false, problem: "" };
      return { workspaceId: "", convId: "", archived: false, problem: `The workspace of this link (${workspaceId}) no longer exists` };
    },

    /** What folders resolve to, or why they can't be resolved. For folders that aren't stored yet (the workspace dialog) */
    async resolveFolders({ folders }: { folders: WorkFolder[] }) {
      return await describeFolders(folders.map(checkWorkFolder));
    },

    /** Add a workspace. `folders`: at least one, the first is the primary folder. `account`: the id of the Claude
        account its conversations run with, "" (or left out) for the default account. Returns its id */
    async addWorkspace(data: { title: string; folders: WorkFolder[]; account?: string }) {
      if (!data.title?.trim())
        throw new Error("A workspace needs a title");
      const folders = checkWorkspaceFolders(data.folders);
      const account = await checkAccount(data.account);
      await prepareWorkFolders(folders, []);
      return await updateState(state => {
        const now = new Date().toISOString();
        const workspace: Workspace = {
          id: newWorkspaceId(),
          title: data.title.trim(),
          started: now,
          updated: now,
          folders,
          ...(account ? { account } : {}),
          conversations: []
        };
        state.workspaces.push(workspace);
        return workspace.id;
      });
    },

    /** Change a workspace's properties. A change of folders applies to the next turn of its conversations; those that
        run keep the folder they started in. A change of account (`account`, left out: unchanged) applies to its new
        conversations: the ones it has stay with their account's folder */
    async updateWorkspace(data: { workspaceId: string; title: string; folders: WorkFolder[]; account?: string }) {
      if (!data.title?.trim())
        throw new Error("A workspace needs a title");
      const folders = checkWorkspaceFolders(data.folders);
      const account = data.account === undefined ? undefined : await checkAccount(data.account);
      const current = getWorkspace(await readState(), data.workspaceId);
      checkNotArchived(current);
      await prepareWorkFolders(folders, current.folders);
      await updateState(state => {
        const workspace = getWorkspace(state, data.workspaceId);
        checkNotArchived(workspace);
        workspace.title = data.title.trim();
        workspace.folders = folders;
        if (account === defaultAccountId)
          delete workspace.account;
        else if (account !== undefined)
          workspace.account = account;
        touchWorkspace(workspace);
      });
      await notifyWorkspaceChanged(data.workspaceId);
    },

    /* The work locations: the git checkouts Claude listed for a conversation (see worklocations.ts). Changing them
       doesn't count as updating the workspace either */

    /** List a git checkout that the user picked for a conversation, as Claude does (see worklocations.ts). The folder
        must be absolute */
    async addWorkLocation({ workspaceId, convId, folder }: { workspaceId: string; convId: string; folder: string }) {
      if (typeof folder !== "string" || !path.isAbsolute(folder))
        throw new Error("A work location needs an absolute folder");
      await addWorkLocation(workspaceId, convId, folder);
    },

    /** Forget a work location of a conversation. Its folder is kept */
    async removeWorkLocation({ workspaceId, convId, location }: { workspaceId: string; convId: string; location: string }) {
      await removeWorkLocation(workspaceId, convId, location);
    },

    /** Delete a workspace. Running Claude turns are interrupted and the workspace's folder (the logs of its
        conversations) is deleted. Claude's transcripts stay in ~/.claude */
    async deleteWorkspace({ workspaceId }: { workspaceId: string }) {
      const workspace = getWorkspace(await readState(), workspaceId);
      for (const conv of workspace.conversations)
        conversations.interrupt(conv.id);
      await updateState(state => {
        state.workspaces = state.workspaces.filter(t => t.id !== workspaceId);
      });
      await rm(getWorkspaceDir(workspaceId), { recursive: true, force: true });
      await dropWorkspaceInboxMessages(workspaceId);
    },

    async listConversations({ workspaceId }: { workspaceId: string }) {
      return await listConversationsIn(getWorkspace(await readState(), workspaceId));
    },

    /** The conversations of several workspaces at once, eg. of all of them. A workspace that doesn't exist (anymore) is
        left out */
    async listConversationsOf({ workspaceIds }: { workspaceIds: string[] }) {
      const wanted = new Set(workspaceIds);
      const workspaces = (await readState()).workspaces.filter(workspace => wanted.has(workspace.id));
      return await Promise.all(workspaces.map(async workspace => ({ workspaceId: workspace.id, conversations: await listConversationsIn(workspace) })));
    },

    /** The chat items of a Claude conversation. What is streaming in is pushed separately (see push.ts), with the
        transcriptVersion that tells when to call this again */
    async getChat({ workspaceId, convId }: { workspaceId: string; convId: string }): Promise<{ convId: string; transcriptVersion: number; items: ChatItem[]; context: ContextStats | null; turns: TurnUsage[]; tasks: ClaudeTask[] }> {
      const state = await readState();
      const conv = getConversation(state, workspaceId, convId);
      const folders = await getConversationFolders(getWorkspace(state, workspaceId), conv);
      const live = conversations.getLive(convId); //before reading the transcript: rather fetch once too often
      //All sessions the conversation was in: the ones summarized by /resume-after-summary stay in the chat, to scroll back to
      const sessions = await Promise.all(getConversationSessions(conv).map(async session => ({
        ...session,
        messages: await readWholeTranscript(session.sessionId, conv.cwd, conv.claudeConfigDir),
        subagents: await readSubagentTranscripts(session.sessionId, conv.cwd, conv.claudeConfigDir)
      })));
      await loadModels();
      const items = sessionsToChatItems(sessions, new Set(live.requests.map(request => request.id)), folders, conversations.isActive(convId));
      //The context is the current session's, since it was compacted (if it was, and Claude responded since). The usage
      //of each session's turns counts up from its own start
      const current = sessions.at(-1)!.messages;
      const context = getContextStats(sinceCompaction(current), conv.contextWindow) ?? getContextStats(current, conv.contextWindow);
      const turns = sessions.flatMap(session => getTurnUsage(session.messages, session.subagents));
      //Show the prompt of a running turn until Claude has written it to the transcript
      const pending = live.running ? live.prompt : !items.length ? conv.prompt : "";
      if (pending) {
        //The summary a new session starts from (/resume-after-summary) is shown as a step, like the transcript's
        const summary = parseResumePrompt(pending);
        const pendingItems: ChatItem[] = summary !== null
          ? [{ key: "pending", role: "summary", html: renderSummaryStep(summary, getPendingStep(conv.summaryResumes?.at(-1), sessions), folders) }]
          : userTextItems(pending, "pending", undefined, folders);
        const first = pendingItems[0];
        if (first && items.findLast(found => found.role === first.role)?.html !== first.html)
          items.push(...pendingItems);
      }
      //Claude's own task list, as the current session's transcript has it (see claudetasks.ts). A session that
      //started from a summary has a list of its own
      return { convId, transcriptVersion: live.transcriptVersion, items, context, turns, tasks: deriveTasks(current) };
    },

    /** A file a chat message links to (see filelinks.ts), for the inline viewer: its lines, around `line` if it is
        long. Only files in the conversation's work folders */
    async getFileView({ workspaceId, convId, path: file, line }: { workspaceId: string; convId: string; path: string; line?: number }): Promise<FileView> {
      return await readFileView(await getChatFolders(workspaceId, convId), file, typeof line === "number" ? line : undefined);
    },

    /** The changes to a file a chat message links to: uncommitted, or else the last commit that changed it */
    async getFileDiff({ workspaceId, convId, path: file }: { workspaceId: string; convId: string; path: string }): Promise<FileDiff> {
      return await getFileDiff(await getChatFolders(workspaceId, convId), file);
    },

    /** A GitHub or GitLab link to a file a chat message links to, at the current commit. null if its repository has no
        remote */
    async getFileWebLink({ workspaceId, convId, path: file, line, endLine }: { workspaceId: string; convId: string; path: string; line?: number; endLine?: number }) {
      const num = (value: unknown) => typeof value === "number" && value > 0 ? value : undefined;
      return await getFileWebLink(await getChatFolders(workspaceId, convId), file, num(line), num(endLine));
    },

    /** Show a file a chat message links to in the file manager (the Finder) of the machine the backend runs on. The
        UI only offers it when it runs on that machine too */
    async revealFile({ workspaceId, convId, path: file }: { workspaceId: string; convId: string; path: string }) {
      await revealFile(await getChatFolders(workspaceId, convId), file);
    },

    /** Start a Claude conversation. `images` and `files` go along with the prompt; the prompt may be empty if there
        are any. The files are stored with the conversation, and their paths are added to the prompt.
        `draftId`: the draft for a new conversation it is started from. That draft is removed, and its files go to the
        conversation: their paths are added to the prompt, the images among them are sent along too */
    async startConversation(data: { workspaceId: string; prompt: string; images?: PromptImage[]; files?: PromptFile[]; name?: string; permissionMode?: string; model?: string; draftId?: string; inboxIds?: string[] }) {
      using lock = await startLock();
      void lock;
      const images = checkPromptImages(data.images);
      const sentFiles = checkPromptFiles(data.files);
      let prompt = data.prompt;
      //Hooivork's own commands (see commands.ts) are for a conversation that has started
      const command = await findCommand(prompt);
      if (command?.command)
        throw new Error(`/${command.definition.name} is for a conversation that has started: send it to that conversation`);
      if (data.inboxIds !== undefined && !data.draftId)
        throw new Error("Messages from other conversations can only go along from a draft they wait in");
      if (!prompt.trim() && !images.length && !sentFiles.length && !data.draftId)
        throw new Error("A conversation needs a prompt");
      checkPermissionMode(data.permissionMode);
      checkModel(data.model);
      const startState = await readState();
      checkNotArchived(getWorkspace(startState, data.workspaceId));
      //The messages from other conversations that wait in the draft, attached by the user
      const outgoing = data.draftId ? await getOutgoingInboxMessages(data.workspaceId, data.draftId, data.inboxIds) : [];
      //A draft for a new conversation has its conversation id already (see shared/links.ts), so links to it lead here.
      //Unless another conversation has it: eg. every workspace's draft from older versions had the same id
      const draftConvId = data.draftId ? conversationIdOfDraft(data.draftId) : "";
      const convId = draftConvId && !findConversation(startState, draftConvId) ? draftConvId : newConversationId();
      const { primary: startFolder, additional: folders } = await resolveWorkspaceFolders(getWorkspace(startState, data.workspaceId));
      //The workspace's account: the conversation stays with its folder, where its transcript will be
      const claudeConfigDir = await getWorkspaceConfigDir(getWorkspace(startState, data.workspaceId));
      //The files of the draft (attached by Claude) and the ones sent along now: one paragraph with all their paths
      const draft = data.draftId ? await takeDraft(data.workspaceId, data.draftId, convId) : { files: [], name: "" };
      const draftFiles = draft.files;
      //A title given now wins over the draft's
      const name = data.name?.trim() || draft.name;
      const draftImages = draftFiles.length ? (await describeHandedOverFiles(draftFiles, images.length)).images : [];
      const stored = await savePromptFiles(data.workspaceId, convId, withOutgoingFiles(sentFiles, outgoing));
      prompt = composeMessage(startState, prompt, outgoing, stored, sentFiles.length);
      if (draftFiles.length || stored.length) {
        const described = describeSentFiles([...draftFiles, ...stored].map(file => file.path), draftImages.length > 0);
        prompt = prompt.trim() ? `${prompt}\n\n${described}` : described;
        images.push(...draftImages);
      }
      if (!prompt.trim() && !images.length)
        throw new Error("A conversation needs a prompt");
      const additional = withHandedOverFiles(data.workspaceId, convId, folders);
      await updateState(state => {
        const workspace = getWorkspace(state, data.workspaceId);
        workspace.conversations.push({
          id: convId,
          sessionId: "",
          //Until Claude has a title for it, without a name of yours
          name: name || `${workspace.title} #${workspace.conversations.length + 1}`,
          ...(name ? { nameSetByUser: true } : {}),
          prompt,
          started: new Date().toISOString(),
          startFolder,
          cwd: startFolder,
          ...(claudeConfigDir ? { claudeConfigDir } : {}),
          ...(data.permissionMode ? { permissionMode: data.permissionMode } : {}),
          ...(data.model ? { model: data.model } : {})
        });
        touchWorkspace(workspace);
      });
      conversations.startTurn({ workspaceId: data.workspaceId, convId, sessionId: "", cwd: startFolder, claudeConfigDir, additionalDirectories: additional, prompt, images, model: data.model ?? "", permissionMode: data.permissionMode ?? "" });
      await markInboxMessagesSent(outgoing);
      //The other messages that waited in the draft now wait in the conversation
      if (data.draftId)
        await retargetInboxMessages(data.draftId, data.workspaceId, convId);
      return convId;
    },

    /** Run a macro (`hooivork run`, see "Macros" in doc/settings.md): start a conversation in its workspace with its
        prompt, `text` filled in for {{text}}. With `draft`, add the prompt as a draft for a new conversation instead,
        which the user sends. `title`: the name of the conversation (or the draft's title). Returns where it went, and
        the link to it */
    async runMacro({ name, text = "", title = "", draft = false }: { name: string; text?: string; title?: string; draft?: boolean }): Promise<{ workspaceId: string; convId: string; draftId: string; link: string }> {
      if (typeof name !== "string" || typeof text !== "string" || typeof title !== "string" || typeof draft !== "boolean")
        throw new Error("Invalid arguments for runMacro");
      const settings = await readSettings();
      const macro = findMacro(settings.macros, name);
      if (!macro)
        throw new Error(settings.macros.length
          ? `There is no macro named '${name}'. The macros are: ${settings.macros.map(m => m.name).join(", ")}`
          : `There is no macro named '${name}': there are no macros yet. Add them on the Macros page of Hooivork's settings`);
      const workspace = (await readState()).workspaces.find(w => w.id === macro.workspaceId);
      if (!workspace)
        throw new Error(`The workspace of macro '${macro.name}' no longer exists: choose another one on the Macros page of Hooivork's settings`);
      const prompt = expandMacro(macro, { text });
      const workspaceId = workspace.id;
      if (draft) {
        const { id } = await addNewConversationDraft(workspaceId, prompt, [], title);
        return { workspaceId, convId: "", draftId: id, link: conversationUrl(getBaseUrl(), { workspaceId, convId: conversationIdOfDraft(id) }) };
      }
      //No browser chose a model or permission mode: "last used" is remembered per browser, so it is Claude Code's default
      const fixed = (setting: string) => setting === lastUsed ? "" : setting;
      const convId = await api.startConversation({ workspaceId, prompt, name: title, model: fixed(settings.newConversationModel), permissionMode: fixed(settings.newConversationPermissionMode) });
      return { workspaceId, convId, draftId: "", link: conversationUrl(getBaseUrl(), { workspaceId, convId }) };
    },

    /** Fork a Claude conversation at one of your messages: a new conversation in the same workspace with the history
        before that message (a copy of the transcript, see the SDK's forkSession), and the message in its message
        box, to change and send again. The original stays as it is. Returns the new conversation's id */
    async forkConversation({ workspaceId, convId, messageId }: { workspaceId: string; convId: string; messageId: string }) {
      const state = await readState();
      const conv = getConversation(state, workspaceId, convId);
      checkNotArchived(getWorkspace(state, workspaceId));
      if (!conv.sessionId)
        throw new Error("Only a conversation that has started can be forked");
      const { text, inbox, sessionId: forkedSession, previousId, summaryResumes } = await findForkPoint(conv, messageId);
      const name = `${conv.name} (fork)`;
      //Forking from the first message: there is no history to copy, the fork starts a new session when you send
      const sessionId = previousId ? (await forkSession(forkedSession, { dir: conv.cwd, upToMessageId: previousId, title: name }, conv.claudeConfigDir)).sessionId : "";

      const newConvId = newConversationId();
      await updateState(state => {
        const workspace = getWorkspace(state, workspaceId);
        workspace.conversations.push({
          id: newConvId,
          sessionId,
          name,
          ...(conv.nameSetByUser ? { nameSetByUser: true } : {}),
          prompt: sessionId ? conv.prompt : "",
          started: new Date().toISOString(),
          startFolder: conv.startFolder,
          cwd: conv.cwd,
          //The fork's transcript is a copy in the same account's folder
          ...(conv.claudeConfigDir ? { claudeConfigDir: conv.claudeConfigDir } : {}),
          ...(conv.permissionMode ? { permissionMode: conv.permissionMode } : {}),
          ...(conv.model ? { model: conv.model } : {}),
          //The sessions before it aren't copied: both conversations only read them
          ...(sessionId && summaryResumes.length ? { summaryResumes } : {})
        });
        touchWorkspace(workspace);
      });
      await setConversationDraft(workspaceId, newConvId, text);
      await copyInboxMessages(workspaceId, newConvId, inbox);
      return newConvId;
    },

    /** Claude Code's commands and skills for the menu of the message box: in the folders of the conversation, or
        without one in those a new conversation of the workspace starts in. Hooivork's own commands aren't in it (the
        UI has them), nor the ones src/hooivork.yaml hides */
    async getSlashCommands({ workspaceId, convId }: { workspaceId: string; convId?: string }): Promise<SlashCommandInfo[]> {
      if (!services.slashCommands)
        return [];
      const state = await readState();
      if (convId) {
        const conv = getConversation(state, workspaceId, convId);
        return await services.slashCommands.get(conv.cwd, await getAdditionalFolders(workspaceId, convId, conv.cwd), conv.claudeConfigDir);
      }
      const workspace = getWorkspace(state, workspaceId);
      const { primary, additional } = await resolveWorkspaceFolders(workspace);
      return await services.slashCommands.get(primary, additional, await getWorkspaceConfigDir(workspace));
    },

    /** Send a message to a Claude conversation, with images and other files. The files are stored with the
        conversation, and Claude gets their paths below the text */
    async sendMessage({ workspaceId, convId, text, images: sentImages, files: sentFiles, inboxIds }: { workspaceId: string; convId: string; text: string; images?: PromptImage[]; files?: PromptFile[]; inboxIds?: string[] }) {
      const images = checkPromptImages(sentImages);
      const checkedFiles = checkPromptFiles(sentFiles);
      //The messages from other conversations that the user attached (or sent with Send now): they go along
      const outgoing = await getOutgoingInboxMessages(workspaceId, convId, inboxIds);
      if (!text.trim() && !images.length && !checkedFiles.length && !outgoing.length)
        return;
      //One of Hooivork's own commands (see hooivork.yaml and commands.ts), eg. /blocked: it runs instead of the turn.
      //It may refuse the message right away. Not with messages from other conversations: then it goes to Claude
      const found = outgoing.length ? null : await findCommand(text);
      const command = found?.command?.({ args: found.args, images, files: checkedFiles, conversations }) ?? null;
      const conv = await updateState(state => {
        const found = getConversation(state, workspaceId, convId);
        checkNotArchived(getWorkspace(state, workspaceId), found);
        command?.check?.(found);
        delete found.unread;
        found.lastMessage = new Date().toISOString();
        touchWorkspace(getWorkspace(state, workspaceId));
        return found;
      });
      //A conversation stays in the folder it started in (Claude keeps its transcripts per folder), but gets the
      //workspace's other folders as they are now
      //Before the additional folders are determined: the folder with the files is one of them once it exists
      const files = await savePromptFiles(workspaceId, convId, withOutgoingFiles(checkedFiles, outgoing));
      const additional = await getAdditionalFolders(workspaceId, convId, conv.cwd);
      //What became of the messages this conversation sent to others, that it wasn't told yet (see takeSenderNotes).
      //Not with a command of Claude Code (eg. /compact, or a skill): the note would be its arguments
      const notes = command || isSlashCommand(text) ? [] : await takeSenderNotes(convId);
      //What you did with the steps Claude left for you, that it wasn't told yet. It only counts as told once the
      //message was sent. Not with a command of Claude Code either
      const leftNote = command || isSlashCommand(text) ? null : await getLeftNote(convId);
      const prompt = command ? text : composeMessage(await readState(), text, outgoing, files, checkedFiles.length, notes.length ? formatSenderNote(notes) : "", leftNote?.note ?? "");
      //You take over: the resolved and stopped blockers are over. Before the turn starts: once it runs, the message
      //must go to Claude right away
      await handleBlockers(convId, false);
      const turn = { workspaceId, convId, sessionId: conv.sessionId, cwd: conv.cwd, claudeConfigDir: conv.claudeConfigDir, additionalDirectories: additional, prompt, images, files, inbox: outgoing, model: conv.model ?? "", permissionMode: conv.permissionMode ?? "" };
      try {
        if (command)
          await command.run(turn);
        else
          conversations.startTurn(turn);
      } catch (e) {
        await removeSentFiles(files); //eg. Claude is stopping: the message stays in the message box, with its files
        throw e;
      }
      await markInboxMessagesSent(outgoing);
      if (leftNote)
        await markLeftTold(convId, leftNote.items);
    },

    /** Change a conversation's name, or a Claude conversation's permission mode or model. A Claude Code that runs
        for it (a turn, or kept for background tasks) switches right away, otherwise the next turn starts with them.
        An empty name lets a Claude conversation follow Claude's title again. What's left out stays as it is */
    async updateConversation({ workspaceId, convId, name, permissionMode, model }: { workspaceId: string; convId: string; name?: string; permissionMode?: string; model?: string }) {
      const conv = getChangeableConversation(await readState(), workspaceId, convId);
      checkPermissionMode(permissionMode);
      checkModel(model);
      //First the running Claude Code: if it refuses, nothing is stored. It may end up in another mode than asked
      const effectiveMode = await conversations.applySettings(convId, {
        ...(permissionMode !== undefined ? { permissionMode } : {}),
        ...(model !== undefined ? { model } : {})
      }) ?? permissionMode;
      await updateState(state => {
        const found = getConversation(state, workspaceId, convId);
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
    async answerRequest({ workspaceId, convId, requestId, ...answer }: { workspaceId: string; convId: string; requestId: string } & RequestAnswer) {
      getChangeableConversation(await readState(), workspaceId, convId); //also checks that it exists in this workspace
      conversations.answerRequest(convId, String(requestId), { allow: answer.allow === true, answers: answer.answers, message: answer.message, always: answer.always === true });
    },

    /** Cancel a message sent while Claude works, that Claude hasn't read yet (one of `queued` in the live state).
        Returns its text, images and files, to put them back in the message box: the copies of the files that were
        stored with the conversation are deleted. Messages from other conversations that went along with it wait again,
        attached to your next message. Fails once Claude has read it */
    async cancelQueuedMessage({ workspaceId, convId, messageId }: { workspaceId: string; convId: string; messageId: string }) {
      getChangeableConversation(await readState(), workspaceId, convId); //also checks that it exists in this workspace
      const { text: sent, images, files, inbox } = await conversations.cancelQueued(convId, String(messageId));
      //Without the notes Hooivork added: Claude didn't read them, so it is told again
      const { text, leftIds, noteIds } = splitAddedBlocks(sent);
      await untellLeft(convId, leftIds);
      await untellSenderNotes(convId, noteIds);
      //Your own files come first (see withOutgoingFiles). The others go back with the message they belong to
      const ownFiles = files.length - inbox.reduce((count, message) => count + message.files.length, 0);
      await returnInboxMessages(workspaceId, convId, inbox);
      const back = await takeBackSentFiles(files.slice(0, ownFiles));
      await removeSentFiles(files.slice(ownFiles));
      return { text, images, files: back };
    },

    /** Interrupt Claude's turn */
    async stopConversation({ workspaceId, convId }: { workspaceId: string; convId: string }) {
      getChangeableConversation(await readState(), workspaceId, convId);
      conversations.interrupt(convId);
    },

    /** Dismiss what a Claude conversation wants from you: a question, a turn cut off by a restart to resume, or open
        questions and permission requests (that stops the turn). Its status becomes Dismissed */
    async dismissConversation({ workspaceId, convId }: { workspaceId: string; convId: string }) {
      const conv = getChangeableConversation(await readState(), workspaceId, convId);
      if (!dismissable.includes(getClaudeStatus(conv, conversations, await getInboxSummary()).status))
        throw new Error("This conversation doesn't wait for you");
      //Resolved and stopped blockers are over, proposals are rejected
      await handleBlockers(convId, true);
      await conversations.dismiss(convId);
    },

    /** Archive a conversation that is Done or Dismissed (see convstatus.ts) */
    async archiveConversation({ workspaceId, convId }: { workspaceId: string; convId: string }) {
      await archiveConversation(conversations, workspaceId, convId);
    },

    /** Make an archived conversation normal again: it is Done or Dismissed as before */
    async unarchiveConversation({ workspaceId, convId }: { workspaceId: string; convId: string }) {
      await unarchiveConversation(workspaceId, convId);
    },

    /** Archive a workspace that is done with (see getArchiveProblem). It is then read-only, along with everything in it:
        its settings and its conversations. The UI hides it unless archived workspaces are shown.
        It no longer counts for the waiting count, and its conversations are marked read */
    async archiveWorkspace({ workspaceId }: { workspaceId: string }) {
      const state = await readState();
      const workspace = getWorkspace(state, workspaceId);
      if (workspace.archived)
        return;
      const drafts = await getDraftSummary(workspaceId);
      const inbox = await getInboxSummary();
      const statuses = workspace.conversations.filter(conv => !conv.archived).map(conv => getClaudeStatus(conv, conversations, inbox).status);
      const problem = getArchiveProblem(drafts.newDrafts, statuses);
      if (problem)
        throw new Error(problem);
      await updateState(state => {
        const found = getWorkspace(state, workspaceId);
        found.archived = new Date().toISOString();
        for (const conv of found.conversations)
          delete conv.unread;
      });
      await notifyWorkspaceChanged(workspaceId);
    },

    /** Make an archived workspace normal again. Its conversations are as they were: the ones archived on their own stay so */
    async unarchiveWorkspace({ workspaceId }: { workspaceId: string }) {
      await updateState(state => {
        delete getWorkspace(state, workspaceId).archived;
      });
      await notifyWorkspaceChanged(workspaceId);
    },

    /** Remove a conversation from the workspace. Its transcript stays in ~/.claude, its log in the workspace's folder
        is deleted */
    async removeConversation({ workspaceId, convId }: { workspaceId: string; convId: string }) {
      const state = await readState();
      const conv = getConversation(state, workspaceId, convId);
      checkNotArchived(getWorkspace(state, workspaceId));
      conversations.interrupt(convId);
      await updateState(state => {
        const workspace = getWorkspace(state, workspaceId);
        workspace.conversations = workspace.conversations.filter(c => c.id !== convId);
        touchWorkspace(workspace);
      });
      await removeChatLog(workspaceId, convId);
      await rm(getConversationFilesDir(workspaceId, convId), { recursive: true, force: true });
      //and its browser, with its profile (cookies, logins)
      await browsers.close(convId);
      await rm(getConversationBrowserDir(workspaceId, convId), { recursive: true, force: true });
      await removeBlockerHistory(workspaceId, convId);
      await removeDraft(workspaceId, convId);
      await dropInboxMessages(convId);
    },

    /** Move a conversation to another workspace, with its log. Not while Claude Code runs for it: it works for the
        workspace it started in. It keeps its working folder (Claude keeps its transcripts per
        folder), and gets the new workspace's other folders from its next turn on */
    async moveConversation({ workspaceId, convId, targetWorkspaceId }: { workspaceId: string; convId: string; targetWorkspaceId: string }) {
      const state = await readState();
      const conv = getConversation(state, workspaceId, convId);
      getWorkspace(state, targetWorkspaceId);
      if (targetWorkspaceId === workspaceId)
        return;
      checkNotArchived(getWorkspace(state, workspaceId));
      checkNotArchived(getWorkspace(state, targetWorkspaceId));
      if (conversations.isActive(convId))
        throw new Error("Claude is working on this conversation: stop it first");
      //The paths also check the ids
      const [from, to] = [getConversationLogPath(workspaceId, convId), getConversationLogPath(targetWorkspaceId, convId)];

      await updateState(newState => {
        const source = getWorkspace(newState, workspaceId);
        const target = getWorkspace(newState, targetWorkspaceId);
        const moving = getConversation(newState, workspaceId, convId);
        source.conversations = source.conversations.filter(c => c !== moving);
        delete moving.position; //it comes first in the target's list, like a new one
        target.conversations.push(moving);
        touchWorkspace(source);
        touchWorkspace(target);
      });
      conversations.moveToWorkspace(convId, targetWorkspaceId);

      await mkdir(path.dirname(to), { recursive: true });
      try {
        await rm(to, { recursive: true, force: true });
        await rename(from, to);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") //no log yet
          throw e;
      }
      //and the files handed over with it, the history of its blockers and its browser's profile (closed first: it is
      //in use while open, and its state names the workspace)
      await browsers.close(convId);
      for (const dir of [getConversationFilesDir, getBlockersDir, getConversationBrowserDir]) {
        const [dirFrom, dirTo] = [dir(workspaceId, convId), dir(targetWorkspaceId, convId)];
        if (existsSync(dirFrom)) {
          await rm(dirTo, { recursive: true, force: true });
          await rename(dirFrom, dirTo);
        }
      }
      await moveDraft(workspaceId, convId, targetWorkspaceId);
      await retargetInboxMessages(convId, targetWorkspaceId);
      //its header names the workspace
      await writeChatLog(targetWorkspaceId, convId).catch((e: Error) => console.error(`Cannot write the log of conversation ${convId}: ${e.message}`));
    },

    /** Put the workspaces in the order you dragged them into: `ids` are those the list showed, in their new order (the
        others keep their places between them). null: back to their own order, last updated first. See order.ts */
    async setWorkspaceOrder({ ids }: { ids: string[] | null }) {
      checkIds(ids);
      await updateState(state => {
        if (ids)
          applyListOrder(state.workspaces, workspaceDefaultOrder, ids);
        else
          resetListOrder(state.workspaces);
      });
    },

    /** The same for the conversations of a workspace. null: back to their own order, newest started first */
    async setConversationOrder({ workspaceId, ids }: { workspaceId: string; ids: string[] | null }) {
      checkIds(ids);
      await updateState(state => {
        const workspace = getWorkspace(state, workspaceId);
        checkNotArchived(workspace);
        if (ids)
          applyListOrder(workspace.conversations, conversationDefaultOrder, ids);
        else
          resetListOrder(workspace.conversations);
      });
    },

    /* "Left for you" (see leftforuser.ts). The conversation's steps come with listConversations */

    /** Mark a step Claude left for you as done ("done") or ignore it ("ignored"), or put it back
        on the list (null). It never starts a turn: Claude is told what is done with your next message in the
        conversation, and nothing about what you ignored */
    async setLeftForUser({ workspaceId, convId, itemId, outcome }: { workspaceId: string; convId: string; itemId: string; outcome: LeftOutcome | null }) {
      getChangeableConversation(await readState(), workspaceId, convId);
      await setLeftOutcome(workspaceId, convId, itemId, outcome);
    },

    /* Blockers (see blockers.ts). The conversation's blockers come with listConversations */

    /** Accept a blocker Claude proposed: it is checked from now on */
    async acceptBlocker({ workspaceId, convId, blockerId }: { workspaceId: string; convId: string; blockerId: string }) {
      getChangeableConversation(await readState(), workspaceId, convId);
      await acceptBlocker(workspaceId, convId, String(blockerId));
    },

    /** Remove a blocker with the history of its checks. Rejecting a proposal removes it too */
    async removeBlocker({ workspaceId, convId, blockerId }: { workspaceId: string; convId: string; blockerId: string }) {
      getChangeableConversation(await readState(), workspaceId, convId);
      await removeBlocker(workspaceId, convId, String(blockerId));
    },

    /** Check a stopped blocker again, as often as at the start */
    async resumeBlocker({ workspaceId, convId, blockerId }: { workspaceId: string; convId: string; blockerId: string }) {
      getChangeableConversation(await readState(), workspaceId, convId);
      await resumeBlocker(workspaceId, convId, String(blockerId));
    },

    /** Change a blocker's summary, the instructions of its check or its intervals (minutes). What's left out stays */
    async updateBlocker({ workspaceId, convId, blockerId, summary, checkPrompt, intervalMinutes, maxIntervalMinutes }: { workspaceId: string; convId: string; blockerId: string; summary?: string; checkPrompt?: string; intervalMinutes?: number; maxIntervalMinutes?: number }) {
      getChangeableConversation(await readState(), workspaceId, convId);
      await updateBlocker(workspaceId, convId, String(blockerId), {
        ...typeof summary === "string" ? { summary } : {},
        ...typeof checkPrompt === "string" ? { checkPrompt } : {},
        ...intervalMinutes !== undefined ? { intervalMinutes: Number(intervalMinutes) } : {},
        ...maxIntervalMinutes !== undefined ? { maxIntervalMinutes: Number(maxIntervalMinutes) } : {}
      });
    },

    /** Check a blocker now, outside its schedule. It runs in the background */
    async checkBlockerNow({ workspaceId, convId, blockerId }: { workspaceId: string; convId: string; blockerId: string }) {
      getChangeableConversation(await readState(), workspaceId, convId);
      if (!services.blockers)
        throw new Error("Blockers aren't checked here");
      await services.blockers.checkNow(workspaceId, convId, String(blockerId));
    },

    /** The checks in a blocker's history, newest first, with their outcome, tokens and cost */
    async listBlockerChecks({ workspaceId, convId, blockerId }: { workspaceId: string; convId: string; blockerId: string }) {
      findBlocker(await readState(), workspaceId, convId, String(blockerId));
      return await listChecks(workspaceId, convId, String(blockerId));
    },

    /** One check of a blocker as chat items: its instructions, what it did, and its outcome */
    async getBlockerCheck({ workspaceId, convId, blockerId, checkId }: { workspaceId: string; convId: string; blockerId: string; checkId: string }): Promise<ChatItem[]> {
      findBlocker(await readState(), workspaceId, convId, String(blockerId));
      return await readCheck(workspaceId, convId, String(blockerId), String(checkId), await getChatFolders(workspaceId, convId));
    },

    /** The unsent texts in the workspace's message box, by conversation id, and the drafts for new conversations by their draft id ("new-<hex>"). See drafts.ts */
    async getDrafts({ workspaceId }: { workspaceId: string }): Promise<Drafts> {
      return await getDrafts(workspaceId);
    },

    /** Save (or with an empty text or null: remove) the draft for a conversation, or with a draft id ("new-<hex>") a draft for a new conversation */
    async saveDraft({ workspaceId, convId, draft }: { workspaceId: string; convId: string; draft: Draft | null }) {
      await saveDraft(workspaceId, convId, draft);
    },

    /** Throw away a draft for a new conversation, with the files attached to it */
    async discardDraft({ workspaceId, draftId }: { workspaceId: string; draftId: string }) {
      await discardDraft(workspaceId, draftId);
      await dropInboxMessages(draftId);
    },

    /** The messages from other conversations that wait in the workspace's conversations and drafts for new
        conversations (see inbox.ts), oldest first. `target` is the conversation or draft they wait in */
    async getInbox({ workspaceId }: { workspaceId: string }) {
      getWorkspace(await readState(), workspaceId);
      return (await getInbox(workspaceId)).map(message => ({
        id: message.id,
        target: message.target,
        from: message.from,
        text: message.text,
        editedText: message.editedText ?? null,
        editing: Boolean(message.editing),
        attached: Boolean(message.attached),
        files: message.files ?? [],
        received: message.received,
        newer: message.newer ? { text: message.newer.text, files: message.newer.files ?? [], received: message.newer.received } : null
      }));
    },

    /** Store your version of a message from another conversation, or with null go back to its original text. It
        ends editing it */
    async editInboxMessage({ workspaceId, messageId, text }: { workspaceId: string; messageId: string; text: string | null }) {
      if (text !== null && typeof text !== "string")
        throw new Error("Invalid text");
      await editInboxMessage(workspaceId, messageId, text);
    },

    /** You started or stopped editing a message from another conversation: a newer message from the same
        conversation doesn't replace it meanwhile */
    async setInboxMessageEditing({ workspaceId, messageId, editing }: { workspaceId: string; messageId: string; editing: boolean }) {
      await setInboxMessageEditing(workspaceId, messageId, Boolean(editing));
    },

    /** Attach a message from another conversation to your next message (or take it back) */
    async setInboxMessageAttached({ workspaceId, messageId, attached }: { workspaceId: string; messageId: string; attached: boolean }) {
      await setInboxMessageAttached(workspaceId, messageId, Boolean(attached));
    },

    /** Drop a message from another conversation without sending it */
    async dismissInboxMessage({ workspaceId, messageId }: { workspaceId: string; messageId: string }) {
      await dismissInboxMessage(workspaceId, messageId);
    },

    /** For a message you edited that has a newer version from the same conversation: keep yours, or take the newer one */
    async resolveNewerInboxMessage({ workspaceId, messageId, take }: { workspaceId: string; messageId: string; take: boolean }) {
      await resolveNewerInboxMessage(workspaceId, messageId, Boolean(take));
    },

    /** Remove a file attached to a draft for a new conversation */
    async removeDraftFile({ workspaceId, draftId, name }: { workspaceId: string; draftId: string; name: string }) {
      await removeDraftFile(workspaceId, draftId, name);
    },

    /** Claude's plan usage limits of each account (by account id, "" for the default account) as last fetched (see
        usage.ts), null for an account whose usage isn't known yet. Every browser gets them pushed when they're
        fetched again */
    async getUsage(): Promise<Record<string, UsageReport | null>> {
      return services.usage?.current() ?? {};
    },

    /** Fetch an account's plan usage limits now, eg. when you open the usage popup. `account`: "" (or left out) for
        the default account */
    async refreshUsage({ account = defaultAccountId }: { account?: string } = {}): Promise<UsageReport | null> {
      return await services.usage?.refresh(account) ?? null;
    },

    /** The Claude accounts, the default one first, with what Claude Code reports about their login and how many
        workspaces use each. Starts Claude Code for each account to ask */
    async listAccounts(): Promise<AccountInfo[]> {
      const [settings, state] = await Promise.all([readSettings(), readState()]);
      const accounts = [{ id: defaultAccountId, title: defaultAccountTitle, configDir: getDefaultConfigDir() }, ...settings.accounts];
      return await Promise.all(accounts.map(async account => {
        const configDir = account.id ? getAccountConfigDir(settings, account.id) : undefined;
        let status: AuthStatus | null = null;
        let statusError = "";
        try {
          status = await getAuthStatus(configDir);
        } catch (e) {
          statusError = (e as Error).message;
        }
        return {
          id: account.id,
          title: account.title,
          configDir: account.configDir,
          path: withTilde(configDir ?? getDefaultConfigDir()),
          workspaces: state.workspaces.filter(workspace => (workspace.account ?? defaultAccountId) === account.id).length,
          status,
          statusError
        };
      }));
    },

    /** Add a Claude account: its configuration folder is created if it doesn't exist. Returns its id */
    async addAccount({ title, configDir }: { title: string; configDir: string }): Promise<string> {
      const account = await checkAccountFields(randomBytes(6).toString("hex"), title, configDir);
      await mkdir(resolveConfigDir(account.configDir), { recursive: true, mode: 0o700 });
      const settings = await readSettings();
      await updateSettings({ accounts: [...settings.accounts, account] });
      return account.id;
    },

    /** Change an account's title or folder. The workspaces that use it get the new folder for their new
        conversations; the conversations they have stay with the folder they started in */
    async updateAccount({ id, title, configDir }: { id: string; title: string; configDir: string }) {
      const settings = await readSettings();
      if (!settings.accounts.some(a => a.id === id))
        throw new Error("Unknown Claude account");
      const account = await checkAccountFields(id, title, configDir);
      await mkdir(resolveConfigDir(account.configDir), { recursive: true, mode: 0o700 });
      await updateSettings({ accounts: settings.accounts.map(a => a.id === id ? account : a) });
    },

    /** Remove an account, not its folder. Only while no workspace uses it; its conversations stay with its folder */
    async removeAccount({ id }: { id: string }) {
      const settings = await readSettings();
      const account = settings.accounts.find(a => a.id === id);
      if (!account)
        throw new Error("Unknown Claude account");
      const users = (await readState()).workspaces.filter(workspace => workspace.account === id);
      if (users.length)
        throw new Error(`Account '${account.title}' is used by ${users.length === 1 ? `workspace '${users[0].title}'` : `${users.length} workspaces`}: choose another account for ${users.length === 1 ? "it" : "them"} first`);
      await updateSettings({ accounts: settings.accounts.filter(a => a.id !== id) });
    },

    /** Log in to an account: opens macOS Terminal running \`claude auth login\` with its folder. Returns that command,
        to run yourself where Terminal can't be opened */
    async loginAccount({ id }: { id: string }): Promise<{ command: string; opened: boolean; error: string }> {
      const settings = await readSettings();
      if (id && !settings.accounts.some(a => a.id === id))
        throw new Error("Unknown Claude account");
      const configDir = id ? getAccountConfigDir(settings, id) : undefined;
      const exe = findClaudeExecutable();
      const command = `${configDir ? `CLAUDE_CONFIG_DIR=${shellQuote(configDir)} ` : ""}${exe ? shellQuote(exe) : "claude"} auth login`;
      try {
        await openInTerminal(command);
        return { command, opened: true, error: "" };
      } catch (e) {
        return { command, opened: false, error: (e as Error).message };
      }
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

    /** Change global settings. Every browser gets them pushed. Not the accounts: see addAccount and the like */
    async updateSettings(changes: Partial<Settings>): Promise<Settings> {
      if (changes && Object.hasOwn(changes, "accounts"))
        throw new Error("Change the accounts with addAccount, updateAccount and removeAccount");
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
        Without `convId`: those a new conversation of the workspace gets, without `workspaceId`: those in
        your home folder. `live`: asked from the running one. May take
        some seconds while servers connect. `refresh` asks again, also within the minute */
    async getMcpServers({ workspaceId, convId, refresh = false }: { workspaceId?: string; convId?: string; refresh?: boolean }): Promise<{ servers: McpServerTools[]; live: boolean; folder: string }> {
      const { cwd, additional, configDir } = await getMcpFolders(workspaceId, convId);
      const running = convId ? conversations.getMcpControls(convId) : null;
      if (running && services.mcpTools)
        return { servers: await services.mcpTools.getFromRunning(() => running.mcpServerStatus()), live: true, folder: cwd };
      return { servers: services.mcpTools ? await services.mcpTools.getInFolder(cwd, additional, refresh, configDir) : [], live: false, folder: cwd };
    },

    /** Reconnect, enable or disable an MCP server of a conversation (or of a new one, without `convId`), sign out of
        it, or clear all Claude Code stored for signing in to it: from the MCP servers settings. Answers with the servers after
        it, as getMcpServers does */
    async changeMcpServer({ workspaceId, convId, server, action }: { workspaceId?: string; convId?: string; server: string; action: McpAction }): Promise<{ servers: McpServerTools[]; live: boolean; folder: string }> {
      if (!services.mcpTools)
        throw new Error("Changing MCP servers isn't available");
      if (typeof server !== "string" || !mcpActions.includes(action))
        throw new Error("Unknown action for an MCP server");
      const { cwd, additional, configDir } = await getMcpFolders(workspaceId, convId);
      const running = convId ? conversations.getMcpControls(convId) : null;
      const servers = await services.mcpTools.change(server, action, { cwd, additionalDirectories: additional, configDir }, running);
      if (action === "signOut" || action === "clear")
        void conversations.dropMcpSignIn(server, configDir, running ? convId : undefined);
      return { servers, live: Boolean(running), folder: cwd };
    },

    /** Start signing in to an MCP server of a conversation (or of a new one, without `convId`), from the MCP
        servers settings. `origin`: the address the browser reaches Hooivork at, so the provider can send it back there.
        Answers with the page to sign in on, and how the answer gets back (see mcpsignin.ts) */
    async startMcpSignIn({ workspaceId, convId, server, origin }: { workspaceId?: string; convId?: string; server: string; origin?: string }): Promise<SignInStarted> {
      if (!services.mcpSignIns)
        throw new Error("Signing in to MCP servers isn't available");
      //Signing in stores the credentials in the configuration folder of the account (see accounts.ts)
      const { cwd, additional, configDir } = await getMcpFolders(workspaceId, convId);
      const redirectUri = origin ? getSignInRedirectUri(origin) : undefined;
      return await services.mcpSignIns.start({
        cwd, additionalDirectories: additional, configDir, server, redirectUri,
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

    /** The address you ended up on after signing in, pasted in the MCP servers settings: when the provider sent the browser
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

    /** The conversations' open browsers (see doc/browser.md). Changes are pushed as browser.state */
    async listBrowsers(): Promise<BrowserState[]> {
      return browsers.list().map(browser => browser.getState());
    },

    /** Open a conversation's browser (its Browser tab), at `url` or where it was */
    async openBrowser({ workspaceId, convId, url }: { workspaceId: string; convId: string; url?: string }): Promise<BrowserState> {
      getChangeableConversation(await readState(), workspaceId, convId);
      return (await browsers.open(workspaceId, convId, typeof url === "string" && url.trim() ? url : undefined)).getState();
    },

    /** Go to an address in a conversation's open browser, or back, forward or reload */
    async navigateBrowser({ convId, url, action }: { convId: string; url?: string; action?: "back" | "forward" | "reload" }) {
      const browser = browsers.get(String(convId));
      if (!browser)
        throw new Error("The browser of this conversation isn't open");
      if (action === "back")
        await browser.goBack().catch(() => { }); //a page that doesn't load isn't the API's error: the tab shows it
      else if (action === "forward")
        await browser.goForward().catch(() => { });
      else if (action === "reload")
        await browser.reload().catch(() => { });
      else if (typeof url === "string")
        await browser.navigate(url).catch((e: Error) => {
          if (/^(Not a valid|Only http)/.test(e.message))
            throw e;
        });
    },

    /** Answer the dialog (alert, confirm, prompt) open in a conversation's browser: OK (with the text for a prompt)
        or Cancel */
    async handleBrowserDialog({ convId, accept, promptText }: { convId: string; accept: boolean; promptText?: string }) {
      const browser = browsers.get(String(convId));
      if (!browser)
        throw new Error("The browser of this conversation isn't open");
      await browser.handleDialog(accept === true, typeof promptText === "string" ? promptText : undefined);
    },

    /** Stop the device emulation Claude started with browser_emulate in a conversation's browser (the button in the
        Browser tab's toolbar) */
    async stopBrowserEmulation({ convId }: { convId: string }) {
      const browser = browsers.get(String(convId));
      if (!browser)
        throw new Error("The browser of this conversation isn't open");
      await browser.emulate(null);
    },

    /** Close a conversation's browser and its Browser tab */
    async closeBrowser({ convId }: { convId: string }) {
      await browsers.close(String(convId));
    },

    /** Try the extra listeners that failed again (eg. once the network they're on is up) */
    async retryListeners(): Promise<ListenerStatus[]> {
      if (!services.listeners)
        return [];
      await services.listeners.listeners.apply((await readSettings()).listeners);
      return await services.listeners.listeners.getStatus();
    },

    /** The addresses of this machine that another device could reach, for the Remote access settings to offer */
    async getNetworkAddresses(): Promise<NetworkAddress[]> {
      return getNetworkAddresses();
    },

    /** Whether this computer is kept awake for the paired devices now (the `keepAwake` setting), and whether this
        system can do that at all */
    async getKeepAwake(): Promise<{ supported: boolean; active: boolean; error: string }> {
      return services.keepAwake?.getStatus() ?? { supported: false, active: false, error: "" };
    },

    /** Make a code for pairing a device, for the QR code: it works once, until `expires`. An earlier code that
        wasn't used stops working. See devices.ts */
    async startPairing(): Promise<PairingStart> {
      if (!services.devices)
        throw new Error("Pairing devices isn't available");
      return services.devices.startPairing();
    },

    /** The QR code isn't shown anymore: its pairing code stops working */
    async cancelPairing() {
      services.devices?.cancelPairing();
    },

    /** The devices that used the pairing code and wait for Allow or Deny. Changes are pushed as pairing.requests */
    async getPairingRequests(): Promise<PairingRequest[]> {
      return services.devices?.getRequests() ?? [];
    },

    /** Allow or deny a device that wants to pair. Returns false when its request is gone (expired, or answered in
        another browser) */
    async answerPairingRequest({ id, allow }: { id: string; allow: boolean }): Promise<boolean> {
      return services.devices?.answer(String(id), allow === true) ?? false;
    },

    /** The paired devices, the one seen last first */
    async listDevices(): Promise<PairedDevice[]> {
      return await services.devices?.list() ?? [];
    },

    /** Take a paired device's access away, or that of all of them (without id). Their connections are cut off */
    async revokeDevice({ id }: { id?: string }) {
      if (typeof id === "string")
        await services.devices?.revoke(id);
      else
        await services.devices?.revokeAll();
    }
  };
  return api;
}

export type API = ReturnType<typeof createAPI>;

/** The API calls that a paired device may not do, only a browser with the access token: letting other devices in.
    A paired device has a shell as you all the same; this keeps a pairing from being approved from afar unnoticed */
export const localOnlyCalls: ReadonlySet<string> = new Set<keyof API>(["startPairing", "cancelPairing", "getPairingRequests", "answerPairingRequest"]);
