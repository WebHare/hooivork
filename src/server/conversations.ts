/* Runs Claude Code conversations through the Agent SDK and keeps their live state (running, streamed text, current
   tool). The conversations themselves live in Claude's transcripts (~/.claude/projects/...), so they survive a
   restart of Hooivork; only a turn that is running at that moment is cut off. */

import { query as sdkQuery, type CanUseTool, type McpServerStatus, type Options, type PermissionMode, type PermissionResult, type PermissionUpdate, type Query, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { PromptImage } from "../shared/images.ts";
import type { SentFile } from "../shared/files.ts";
import { withSentFiles } from "./promptfiles.ts";
import type { OutgoingInboxMessage } from "./inbox.ts";
import { readSettings } from "./settings.ts";
import { defaultSettings } from "../shared/settings.ts";
import { getClaudeEnv, getPromptSuggestionEnv, hooivorkClaudePlugin, hooivorkSkillRules } from "./claude.ts";
import { getSessionInfo } from "./accounts.ts";
import { allowedTools, createToolServer, toolServerName } from "./tools.ts";
import type { AttentionKind, PendingRequest } from "../shared/protocol.ts";
import { toSnippet, type Attention } from "./attention.ts";
import { findConversation, getConversation, getWorkspace, readState, touchWorkspace, updateState, type TurnState } from "./state.ts";
import { buildResult, describeRequest, type RequestAnswer } from "./toolrequests.ts";
import { createClassifier, type Classifier } from "./turnoutcome.ts";
import { openBlockers } from "./blockers.ts";
import { getTaskToolOptions } from "./claudetasks.ts";
import { getResultContextWindow } from "./contextstats.ts";
import { loadModels, recordContextWindows } from "./models.ts";
import { readSubagentTranscripts, readTranscript, readWholeTranscript } from "./chatmodel.ts";
import { getTurnUsage } from "./turnusage.ts";
import { createSummarizer, type Summarizer } from "./summarizer.ts";
import { addSummaryResume, getResumePrompt, resumeAfterSummaryCommand, toStoredUsage, type StoredUsage } from "./summaryresume.ts";

export interface LiveState {
  convId: string;
  running: boolean;
  /** Text of the assistant message that is currently streaming in (not yet in the transcript) */
  partial: string;
  /** The summary of Claude's thinking that is streaming in (only with the setting showThinking, see conversations.md) */
  partialThinking: string;
  /** What Claude is doing right now, eg "Bash" while a tool runs */
  activity: string;
  /** Error of the last turn, if any */
  error: string;
  /** The prompt of the running turn, so it can be shown before Claude writes it to the transcript */
  prompt: string;
  /** Messages the user sent while the turn runs, that Claude hasn't taken in yet. In the order they were sent */
  queued: QueuedMessage[];
  /** Tool calls waiting for the user: questions and permission requests. The turn waits until they're answered */
  requests: PendingRequest[];
  /** Increases whenever the transcript (or what we show from it) may have changed. Streaming text doesn't change
      it, so the browser knows when it has to fetch the chat items again */
  transcriptVersion: number;
  /** Claude Code's guess at the user's next prompt, from the end of the last turn. Empty while a turn runs, and when
      there is none (eg. after the first turn, or an error). Not kept across a restart of the backend */
  suggestion: string;
  /** What the background tasks that Claude Code runs now are doing (their descriptions), eg. a Bash command with
      run_in_background. Claude Code continues by itself when one ends, also when no turn runs */
  background: string[];
}

/** A message sent while a turn runs. `id` is the uuid it was sent to Claude Code with */
export interface QueuedMessage {
  id: string;
  text: string;
  /** How many images were sent along with it (only the number: the live state is pushed to the browser often) */
  images: number;
  /** How many other files were sent along with it */
  files: number;
}

export interface StartTurnOptions {
  workspaceId: string;
  convId: string;
  /** Empty to start a new Claude session */
  sessionId: string;
  cwd: string;
  /** The configuration folder of the conversation's account (Conversation.claudeConfigDir), undefined for the default
      account */
  claudeConfigDir?: string;
  /** The other folders of the conversation's workspace, which Claude may also work in (`--add-dir`) */
  additionalDirectories?: string[];
  /** The text of the message. May be empty if it has images */
  prompt: string;
  /** Images sent along with the message, checked by checkPromptImages() */
  images?: PromptImage[];
  /** Other files sent along with the message, as stored for the conversation (savePromptFiles()): Claude gets their
      paths in a paragraph below the text */
  files?: SentFile[];
  /** The messages from other conversations that go along with the message (their text is in `prompt`, and their files
      are the last ones of `files`): to let them wait again when it is cancelled */
  inbox?: OutgoingInboxMessage[];
  model: string;
  permissionMode: string;
  /** The message is the user's /blocked (expanded, see blockers.ts): the blocker Claude registers in this turn is
      checked right away, not a proposal */
  blockerCommand?: boolean;
}

/** The settings of a conversation that can be changed while Claude Code runs. "" is Claude Code's default */
export interface ConversationSettings {
  permissionMode: string;
  model: string;
}

/** What Hooivork uses of the SDK's Query to change (or ask) a running Claude Code. A fake query may leave them out.
    `cancelAsyncMessage` sends Claude Code's cancel_async_message: it drops a message from Claude Code's queue by its
    uuid, and resolves with whether it did (false once Claude Code has taken it in). The SDK's Query has it, but its
    types don't list it */
export type QueryControls = Partial<Pick<Query, "setPermissionMode" | "setModel" | "mcpServerStatus" | "reconnectMcpServer" | "toggleMcpServer">> & {
  /** Signs out of an MCP server. Also not in the SDK's types */
  mcpClearAuth?: (serverName: string) => Promise<unknown>;
  cancelAsyncMessage?: (messageUuid: string) => Promise<boolean>;
};

/** Runs Claude Code: the SDK's query(), or a fake one in the tests. Hooivork passes the prompt as a stream of
    messages (see ClaudeProcess); the classifier (turnoutcome.ts) passes text */
export type QueryFunction = (params: { prompt: string | AsyncIterable<SDKUserMessage>; options: Options }) => AsyncIterable<SDKMessage> & QueryControls;

/** Claude Code's title for a session: the title it generated (or was given with /rename). Undefined while it has
    none. The SDK's getSessionInfo(), or a fake one in the tests */
export type TitleFunction = (sessionId: string, cwd: string, configDir?: string) => Promise<string | undefined>;

/** Longest name a conversation gets from Claude's title */
const maxTitleLength = 80;
/** The longest question report_open_question stores, as for the classifier's (turnoutcome.ts) */
const maxQuestionLength = 80;

export async function getSessionTitle(sessionId: string, cwd: string, configDir?: string) {
  const info = await getSessionInfo(sessionId, { dir: cwd }, configDir);
  //Without a title, the summary is the first prompt: that's no name
  return info?.summary && info.summary !== info.firstPrompt ? info.summary : undefined;
}

export interface RunnerOptions {
  query?: QueryFunction;
  /** How long Stop waits for Claude Code to end a turn that was waiting for the user before aborting it */
  stopGraceMs?: number;
  /** Decides after a turn whether Claude waits for the user (see turnoutcome.ts). null: don't. Defaults to Haiku
      through the SDK, but to null when a fake `query` is given, so tests never reach the real Claude by accident */
  classify?: Classifier | null;
  /** When the last background task ended while no turn runs: how long to wait for Claude Code to continue by itself
      before closing its input. See ClaudeProcess */
  continueGraceMs?: number;
  /** Gets Claude Code's title of a session, which a conversation's name follows. null: don't. Defaults to the SDK's,
      but to null when a fake `query` is given */
  sessionTitle?: TitleFunction | null;
  /** While a turn runs and Claude Code has no title for the session yet: how often to look for one */
  titlePollMs?: number;
  /** Writes the summary for /resume-after-summary (see summarizer.ts). null: the command isn't available. Defaults to
      Haiku through the SDK, but to null when a fake `query` is given */
  summarize?: Summarizer | null;
}

/** The content of a message for Claude: just the text, or with images the images followed by the text (if any) */
export function getMessageContent(text: string, images: PromptImage[]): SDKUserMessage["message"]["content"] {
  if (!images.length)
    return text;
  return [
    ...images.map(image => ({ type: "image" as const, source: { type: "base64" as const, media_type: image.mimeType as "image/png", data: image.data } })),
    ...text.trim() ? [{ type: "text" as const, text }] : []
  ];
}

/** The messages for Claude Code, as the stream that query() reads its prompt from. Claude Code runs until it ends */
class MessageQueue implements AsyncIterable<SDKUserMessage> {
  private messages: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  closed = false;

  /** `uuid` lets Claude Code tell when it takes the message in (command_lifecycle) and which turn answered it */
  push(text: string, images: PromptImage[], uuid: string) {
    this.messages.push({ type: "user", message: { role: "user", content: getMessageContent(text, images) }, parent_tool_use_id: null, uuid } as SDKUserMessage);
    this.wake?.();
  }

  close() {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator]() {
    for (;;) {
      const next = this.messages.shift();
      if (next)
        yield next;
      else if (this.closed)
        return;
      else
        await new Promise<void>(resolve => this.wake = resolve);
    }
  }
}

/** A running Claude Code process of a conversation.

    The prompt goes to Claude Code as a stream of messages that stays open until we close it, not as text. With text,
    the SDK closes Claude Code's input as soon as the turn's result arrives. But when a background task (eg. a Bash
    command with run_in_background) ends after that, Claude Code continues by itself, and every question or
    permission request it then asks fails with "Stream closed": the SDK can't answer it anymore.

    So the input is closed (and Claude Code exits) when a turn ended and no background tasks run. While they do, the
    process is kept: when Claude Code continues by itself, that is a new turn without a prompt, and a message the
    user sends meanwhile goes to the same process. */
interface ClaudeProcess {
  convId: string;
  input: MessageQueue;
  abort: AbortController;
  /** The descriptions of the background tasks that run now, from background_tasks_changed. Ambient ones (watchers)
      don't count */
  backgroundTasks: string[];
  /** What Claude Code last reported with session_state_changed. Undefined if it doesn't report it */
  state: "idle" | "running" | "requires_action" | undefined;
  /** The current turn got its result. The turn ends with it, or with the idle that follows it */
  resultReceived: boolean;
  /** The last result left messages unanswered: no other result comes if they are all cancelled */
  resultLeftUnanswered: boolean;
  /** The uuids of the messages sent to Claude Code that no result answered yet. While there are any, a result
      doesn't end the turn: Claude Code goes on with the next message */
  unanswered: Set<string>;
  /** The paths of the files sent along with messages to this Claude Code: it may read them without asking. The
      folder they are in is only one of its additional directories if it existed when this Claude Code started */
  sentFiles: Set<string>;
  /** Closes the input if Claude Code didn't continue after the last background task ended */
  closeTimer: ReturnType<typeof setTimeout> | null;
  /** Resolves when Claude Code has exited */
  exited: Promise<void>;
  /** The permission mode and model Claude Code runs with (or will start with, until `controls` is set) */
  settings: ConversationSettings;
  /** To change the settings of the running Claude Code. Null until it has been started */
  controls: QueryControls | null;
  /** Claude Code was started in bypassPermissions mode: only then can it switch to that mode later */
  bypassAllowed: boolean;
}

interface Waiting {
  input: Record<string, unknown>;
  /** The permission changes Claude Code suggested, applied by "Always allow". Never taken from the browser */
  suggestions: PermissionUpdate[];
  resolve: (result: PermissionResult) => void;
}

interface LiveConversation extends Omit<LiveState, "background"> {
  workspaceId: string;
  /** The configuration folder of the conversation's account, see StartTurnOptions */
  claudeConfigDir?: string;
  abort: AbortController | null;
  /** The input and the waiting canUseTool call per request id */
  waiting: Map<string, Waiting>;
  /** The user stopped the turn: how it ends isn't an error */
  stopped: boolean;
  /** Claude's final message of the turn, from a successful result */
  finalText: string;
  /** Claude's last text in this turn (not a subagent's) that wasn't empty: the final message when Claude ended its
      turn without text after report_open_question (its result has no text then) */
  lastText?: string;
  /** What Claude reported with report_open_question in this turn that it waits for */
  openQuestion?: string;
  /** The images sent along with the queued messages, by their id, to give them back when one is cancelled */
  queuedImages: Map<string, PromptImage[]>;
  /** The files sent along with the queued messages, by their id, likewise */
  queuedFiles: Map<string, SentFile[]>;
  /** The messages from other conversations that went along with the queued messages, by their id, likewise */
  queuedInbox: Map<string, OutgoingInboxMessage[]>;
  /** Looks for Claude Code's title again, while the turn runs and the session has none yet (see pollTitle) */
  titleTimer?: ReturnType<typeof setTimeout>;
  /** Claude asked to archive the conversation (archive_conversation): done when the turn ends well, see
      requestArchive */
  archiveAfterTurn?: boolean;
  /** The user sent /blocked in this turn: the next blocker Claude registers is accepted (see approveBlocker) */
  blockerApproved?: boolean;
  /** The turn is /resume-after-summary and its summary is still being written: no Claude Code runs for it yet (see
      startSummaryResume) */
  summarizing?: boolean;
}

/** Emits "live" (convId) on every change of a conversation's live state, "status" when a turn starts or ends or
    starts or stops waiting for the user, or when we found out what Claude wants after a turn,
    "turnEnded" (workspaceId, convId) after a turn, and "attention" (workspaceId, convId, Attention) when Claude starts waiting
    for the user or a turn ended and we know how: once a turn ended normally, only after deciding whether it ended
    with a question (so there's one notification, with the question). Not for a turn the user stopped */
export class ConversationRunner extends EventEmitter {
  private conversations = new Map<string, LiveConversation>();
  /** The Claude Code process of a conversation, while it runs */
  private processes = new Map<string, ClaudeProcess>();
  private query: QueryFunction;
  private stopGraceMs: number;
  private continueGraceMs: number;
  private classify: Classifier | null;
  private sessionTitle: TitleFunction | null;
  private titlePollMs: number;
  private summarize: Summarizer | null;
  /** Stores the turn states and dismissals one at a time, see storeTurnState */
  private turnStateQueue: Promise<unknown> = Promise.resolve();

  constructor(options: RunnerOptions = {}) {
    super();
    this.query = options.query ?? sdkQuery;
    this.stopGraceMs = options.stopGraceMs ?? 3000;
    this.continueGraceMs = options.continueGraceMs ?? 60_000;
    this.classify = options.classify !== undefined ? options.classify : options.query ? null : createClassifier(sdkQuery);
    this.sessionTitle = options.sessionTitle !== undefined ? options.sessionTitle : options.query ? null : getSessionTitle;
    this.titlePollMs = options.titlePollMs ?? 2000;
    this.summarize = options.summarize !== undefined ? options.summarize : options.query ? null : createSummarizer(sdkQuery);
  }

  close() {
    for (const proc of this.processes.values())
      proc.abort.abort();
    for (const live of this.conversations.values())
      if (live.summarizing)
        live.abort?.abort();
  }

  getLive(convId: string): LiveState {
    const conv = this.conversations.get(convId);
    //Only the process that runs now: one that ended can't continue anymore
    const proc = this.processes.get(convId);
    const background = proc && !proc.input.closed ? proc.backgroundTasks : [];
    return conv
      ? { convId, running: conv.running, partial: conv.partial, partialThinking: conv.partialThinking, activity: conv.activity, error: conv.error, prompt: conv.prompt, queued: conv.queued, requests: conv.requests, transcriptVersion: conv.transcriptVersion, suggestion: conv.suggestion, background }
      : { convId, running: false, partial: "", partialThinking: "", activity: "", error: "", prompt: "", queued: [], requests: [], transcriptVersion: 0, suggestion: "", background };
  }

  /** Whether a turn ran for the conversation since this backend started. Without one, a stored turn state means
      the turn was cut off by a restart */
  hasRun(convId: string) {
    return this.conversations.has(convId);
  }

  /** Whether Claude Code runs for the conversation: a turn, or a process kept for background tasks or still exiting.
      It works for the workspace it was started for (its tools, the log after the turn), so the conversation can't
      move to another workspace meanwhile */
  isActive(convId: string) {
    return Boolean(this.conversations.get(convId)?.running || this.processes.has(convId));
  }

  /** The conversation moved to another workspace (only while it isn't active) */
  moveToWorkspace(convId: string, workspaceId: string) {
    const live = this.conversations.get(convId);
    if (live)
      live.workspaceId = workspaceId;
  }

  /** Claude's archive_conversation tool, for its own conversation: archive the conversation once the running turn ends. Claude calls it
      in the middle of its turn, so it can't be archived right away. Refuses (returns why) while Claude still waits
      for the user (an open question or permission request), background tasks run, or the user sent another message
      that the turn hasn't answered yet. Otherwise returns "", and the conversation is archived when the turn ends,
      unless it ends with an error, is stopped, a background task runs by then, or Claude's final message turns out
      to ask the user something (see endTurn) */
  /** Claude's report_open_question tool: the turn ends waiting for the user, for `question`. Remembered, and used as
      the turn's outcome instead of asking the classifier (see endTurn). Doesn't end the turn: Claude ends it with its
      reply. Returns why it refuses, or "" */
  reportOpenQuestion(convId: string, question: string): string {
    const live = this.conversations.get(convId);
    if (!live?.running)
      return "No turn of this conversation is running.";
    question = question.replace(/\s+/g, " ").trim();
    if (!question)
      return "No question given: say in a few words what you wait for.";
    live.openQuestion = question.length > maxQuestionLength ? question.slice(0, maxQuestionLength - 1).trimEnd() + "…" : question;
    return "";
  }

  requestArchive(convId: string): string {
    const live = this.conversations.get(convId);
    if (!live?.running)
      return "No turn of this conversation is running.";
    if (live.requests.length)
      return "Not archived: a question or permission request is still waiting for the user.";
    const background = this.processes.get(convId)?.backgroundTasks ?? [];
    if (background.length)
      return `Not archived: background tasks are still running (${background.join("; ")}). Archive only once they have finished.`;
    if (live.queued.length)
      return "Not archived: the user sent another message that you haven't answered yet.";
    live.archiveAfterTurn = true;
    return "";
  }

  /** Claude's register_blocker tool: whether the user asked for the blocker with /blocked in the running turn. Uses
      that up: a second blocker in the same turn is a proposal */
  approveBlocker(convId: string): boolean {
    const live = this.conversations.get(convId);
    if (!live?.running || !live.blockerApproved)
      return false;
    live.blockerApproved = false;
    return true;
  }

  /** Archive the conversation after its turn, if Claude asked for it and the turn ended well. Returns whether it did */
  private async archiveAfterTurn(live: LiveConversation, proc: ClaudeProcess | undefined): Promise<boolean> {
    if (!live.archiveAfterTurn || live.running || live.stopped || live.error || this.conversations.get(live.convId) !== live)
      return false;
    if (proc && !proc.input.closed && proc.backgroundTasks.length)
      return false;
    const run = this.turnStateQueue.then(() => updateState(state => {
      const conv = findConversation(state, live.convId);
      if (!conv || conv.turnState || conv.question || openBlockers(conv).length)
        return false;
      conv.archived = new Date().toISOString();
      delete conv.unread;
      return true;
    }));
    this.turnStateQueue = run.catch(() => { });
    try {
      const archived = await run;
      if (archived)
        this.emit("status");
      return archived;
    } catch (e) {
      console.error(`Cannot archive the conversation: ${(e as Error).message}`);
      return false;
    }
  }

  /** Store what the conversation's turn is doing now (`turnState`), so a restart can tell a turn was cut off.
      A turn that `started` also clears a dismissal and an ignored question to resume (also when it has ended by the time this runs). These run one at
      a time, and store the state at the time they run */
  private storeTurnState(convId: string, started = false) {
    const run = this.turnStateQueue.then(async () => {
      const live = this.conversations.get(convId);
      if (!live)
        return;
      const turnState: TurnState | undefined = live.running ? (live.requests.length ? "input" : "working") : live.error ? "error" : undefined;
      const stored = findConversation(await readState(), convId);
      if (!stored || (stored.turnState === turnState && !(started && (stored.dismissed || stored.resumeIgnored))))
        return; //don't write the state file for nothing
      await updateState(state => {
        const conv = findConversation(state, convId);
        if (!conv)
          return;
        if (turnState)
          conv.turnState = turnState;
        else
          delete conv.turnState;
        if (started) {
          delete conv.dismissed;
          delete conv.resumeIgnored;
        }
      });
    });
    this.turnStateQueue = run.catch(e => console.error(`Cannot store the state of the turn: ${(e as Error).message}`));
  }

  /** Dismiss what the conversation wants from you: a question after its turn, a turn cut off by a restart, or
      open requests (which stops the turn). It shows as Dismissed until the next turn starts */
  async dismiss(convId: string) {
    const live = this.conversations.get(convId);
    if (live?.running) {
      if (!live.requests.length)
        throw new Error("Claude is working on this conversation: stop it first");
      this.interrupt(convId);
    }
    const run = this.turnStateQueue.then(() => updateState(state => {
      const conv = findConversation(state, convId);
      if (!conv)
        throw new Error(`No such conversation '${convId}'`);
      delete conv.question;
      delete conv.turnState;
      delete conv.resumeIgnored;
      conv.dismissed = true;
    }));
    this.turnStateQueue = run.catch(() => { });
    await run;
    this.emit("status");
  }

  /** Send a message. Starts a turn, or, while one runs, goes to the running Claude Code, which takes it in between
      two steps of the turn (when it gets tool results), or else runs it as the next turn right after it */
  startTurn(options: StartTurnOptions) {
    const existing = this.conversations.get(options.convId);
    if (existing?.running) {
      if (existing.summarizing)
        throw new Error("The conversation is being summarized: send your message once Claude has answered");
      this.queueMessage(existing, options.prompt, options.images ?? [], options.files ?? [], options.inbox ?? []);
      if (options.blockerCommand)
        existing.blockerApproved = true;
      return;
    }

    const live: LiveConversation = {
      convId: options.convId,
      workspaceId: options.workspaceId,
      claudeConfigDir: options.claudeConfigDir,
      running: true,
      partial: "",
      partialThinking: "",
      activity: "Starting…",
      error: "",
      prompt: options.prompt,
      queued: [],
      requests: [],
      transcriptVersion: (existing?.transcriptVersion ?? 0) + 1,
      suggestion: "",
      abort: null,
      waiting: new Map,
      stopped: false,
      finalText: "",
      queuedImages: new Map,
      queuedFiles: new Map,
      queuedInbox: new Map,
      blockerApproved: Boolean(options.blockerCommand)
    };

    //Claude Code still runs (background tasks): the message goes to it. Otherwise start it
    let proc = this.processes.get(options.convId);
    if (proc && !proc.input.closed) {
      this.clearCloseTimer(proc);
      proc.resultReceived = false;
      proc.resultLeftUnanswered = false;
    } else {
      proc = this.startProcess(options, proc?.exited);
    }
    live.abort = proc.abort;
    this.conversations.set(options.convId, live);
    const uuid = randomUUID();
    proc.unanswered.add(uuid);
    for (const file of options.files ?? [])
      proc.sentFiles.add(file.path);
    proc.input.push(withSentFiles(options.prompt, options.files ?? []), options.images ?? [], uuid);
    this.emit("live", live.convId);
    this.emit("status");
    this.storeTurnState(live.convId, true);
    void this.setQuestion(live, null); //the user answers it with this turn, or moved on
    this.pollTitle(live);
  }

  /** Whether /resume-after-summary can start for a conversation now. Throws why not */
  checkCanSummarize(conv: { id: string; sessionId: string }) {
    if (!this.summarize)
      throw new Error(`${resumeAfterSummaryCommand} isn't available here`);
    if (!conv.sessionId)
      throw new Error("This conversation has nothing to summarize yet");
    if (this.isActive(conv.id))
      throw new Error(`Claude is still working on this conversation: send ${resumeAfterSummaryCommand} when it's done (or stop it first)`);
  }

  /** /resume-after-summary: go on with the conversation in a new Claude session that starts from a summary of its
      current one (`options.sessionId`). One turn, with `options.prompt` (the command) as its prompt: first the summary
      is written (no Claude Code runs yet, the turn's activity says so), then a new session is started with the
      summary, which Claude answers with a recap. The conversation only switches to the new session when Claude Code
      reports it, so a turn that is stopped or fails before that leaves the conversation as it was */
  startSummaryResume(options: StartTurnOptions) {
    this.checkCanSummarize({ id: options.convId, sessionId: options.sessionId });
    const live: LiveConversation = {
      convId: options.convId,
      workspaceId: options.workspaceId,
      claudeConfigDir: options.claudeConfigDir,
      running: true,
      partial: "",
      partialThinking: "",
      activity: "Summarizing the conversation…",
      error: "",
      prompt: options.prompt,
      queued: [],
      requests: [],
      transcriptVersion: (this.conversations.get(options.convId)?.transcriptVersion ?? 0) + 1,
      suggestion: "",
      abort: new AbortController,
      waiting: new Map,
      stopped: false,
      finalText: "",
      queuedImages: new Map,
      queuedFiles: new Map,
      queuedInbox: new Map,
      summarizing: true
    };
    this.conversations.set(options.convId, live);
    this.emit("live", live.convId);
    this.emit("status");
    this.storeTurnState(live.convId, true);
    void this.setQuestion(live, null);
    void this.summarizeAndResume(live, options, this.summarize!);
  }

  private async summarizeAndResume(live: LiveConversation, options: StartTurnOptions, summarize: Summarizer) {
    const signal = live.abort!.signal;
    let prompt = "";
    try {
      await loadModels();
      //The usage is of the whole session, the summary is made of what Claude still had in its context
      const [messages, whole, subagents] = await Promise.all([readTranscript(options.sessionId, options.cwd, options.claudeConfigDir), readWholeTranscript(options.sessionId, options.cwd, options.claudeConfigDir), readSubagentTranscripts(options.sessionId, options.cwd, options.claudeConfigDir)]);
      const total = getTurnUsage(whole, subagents).at(-1)?.total;
      const before: StoredUsage = total ? toStoredUsage(total) : { responses: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
      signal.throwIfAborted(); //stopped while the transcript was read
      const summary = await summarize(messages, signal, getClaudeEnv(options.claudeConfigDir));
      signal.throwIfAborted();
      await updateState(state => {
        const conv = getConversation(state, live.workspaceId, live.convId);
        if (conv.sessionId !== options.sessionId)
          throw new Error("the conversation changed meanwhile");
        conv.summaryResumes = addSummaryResume(conv, before, summary);
      });
      prompt = getResumePrompt(summary.text);
    } catch (e) {
      if (!live.stopped && !signal.aborted)
        live.error = `Cannot summarize the conversation: ${(e as Error).message}`;
    }
    if (this.conversations.get(live.convId) !== live)
      return;
    if (prompt && !live.stopped && !signal.aborted) {
      //The same turn goes on: Claude Code starts a new session with the summary
      live.running = false;
      live.summarizing = false;
      this.startTurn({ ...options, sessionId: "", prompt, images: [], files: [], blockerCommand: false });
      return;
    }
    //Stopped or failed: the conversation stays in its session
    live.summarizing = false;
    this.changed(live, { running: false, activity: "", abort: null }, true);
    this.emit("status");
    this.storeTurnState(live.convId);
    this.emit("turnEnded", live.workspaceId, live.convId);
    if (live.error)
      this.attention(live, "error", `Error: ${live.error}`);
  }

  private queueMessage(live: LiveConversation, text: string, images: PromptImage[], files: SentFile[], inbox: OutgoingInboxMessage[]) {
    const proc = this.processes.get(live.convId);
    if (live.stopped || !proc || proc.input.closed || proc.abort !== live.abort)
      throw new Error("Claude is stopping, try again when it has stopped");
    const id = randomUUID();
    proc.unanswered.add(id);
    for (const file of files)
      proc.sentFiles.add(file.path);
    proc.input.push(withSentFiles(text, files), images, id);
    if (images.length)
      live.queuedImages.set(id, images);
    if (files.length)
      live.queuedFiles.set(id, files);
    if (inbox.length)
      live.queuedInbox.set(id, inbox);
    this.changed(live, { queued: [...live.queued, { id, text, images: images.length, files: files.length }] });
  }

  /** Cancel a message sent while the turn runs, that Claude Code hasn't taken in yet. Returns its text, images and
      stored files, to put them back in the message box, and the messages from other conversations that went along with
      it. Throws if it's too late */
  async cancelQueued(convId: string, messageId: string): Promise<{ text: string; images: PromptImage[]; files: SentFile[]; inbox: OutgoingInboxMessage[] }> {
    const live = this.conversations.get(convId);
    const message = live?.running ? live.queued.find(queued => queued.id === messageId) : undefined;
    const proc = this.processes.get(convId);
    if (!live || !message || !proc)
      throw new Error("Claude has already read this message");
    if (!proc.controls?.cancelAsyncMessage)
      throw new Error("This version of Claude Code can't cancel a message");
    const images = live.queuedImages.get(messageId) ?? [];
    const files = live.queuedFiles.get(messageId) ?? [];
    const inbox = live.queuedInbox.get(messageId) ?? [];
    if (!await proc.controls.cancelAsyncMessage(messageId))
      throw new Error("Claude has already read this message");
    this.dropQueued(proc, messageId);
    return { text: message.text, images, files, inbox };
  }

  /** A queued message was cancelled: Claude Code won't run it */
  private dropQueued(proc: ClaudeProcess, messageId: string) {
    const live = this.current(proc);
    if (!proc.unanswered.delete(messageId) || !live.running)
      return;
    live.queuedImages.delete(messageId);
    live.queuedFiles.delete(messageId);
    live.queuedInbox.delete(messageId);
    this.changed(live, { queued: live.queued.filter(queued => queued.id !== messageId) });
    //The last result only waited for the messages that are now cancelled: no other result comes
    if (!proc.unanswered.size && proc.resultLeftUnanswered) {
      proc.resultLeftUnanswered = false;
      proc.resultReceived = true;
      if (proc.state === undefined || proc.state === "idle")
        this.endTurn(live, proc);
    }
  }

  /** Stop the running turn. Without one, a Claude Code process that is only kept for its background tasks is
      stopped (eg. when the conversation is removed). Returns whether a turn was running */
  interrupt(convId: string) {
    const conv = this.conversations.get(convId);
    if (!conv?.running || !conv.abort) {
      this.processes.get(convId)?.abort.abort();
      return false;
    }
    conv.stopped = true;
    if (conv.waiting.size) {
      /* Claude waits for the user: deny with interrupt, so Claude Code ends the turn itself. Aborting right away
         would close the permission channel first, and Claude would carry on with that error for a moment */
      for (const [id, waiting] of [...conv.waiting]) {
        this.endRequest(conv, id);
        waiting.resolve({ behavior: "deny", message: "The user stopped the turn.", interrupt: true });
      }
      const abort = conv.abort;
      setTimeout(() => abort.abort(), this.stopGraceMs).unref();
    } else {
      conv.abort.abort();
    }
    return true;
  }

  /** Answer a request of a running turn: its tool call continues (or is denied) */
  answerRequest(convId: string, requestId: string, answer: RequestAnswer) {
    const conv = this.conversations.get(convId);
    const request = conv?.requests.find(r => r.id === requestId);
    const waiting = conv?.waiting.get(requestId);
    if (!conv || !request || !waiting)
      throw new Error("This question has already been answered or is no longer open");
    const result = buildResult(request, waiting.input, answer, waiting.suggestions);
    this.endRequest(conv, requestId);
    waiting.resolve(result);
  }

  /** Change the permission mode and the model of the Claude Code that runs for the conversation (for a turn, or
      kept for its background tasks), so they take effect right away. Without one there is nothing to do: the next
      turn starts Claude Code with the stored settings. Resolves with the permission mode now in effect, which can
      differ from the one asked for, or undefined if it wasn't changed (or Claude Code didn't tell) */
  async applySettings(convId: string, changes: Partial<ConversationSettings>): Promise<string | undefined> {
    const proc = this.processes.get(convId);
    if (!proc || proc.input.closed)
      return undefined;
    if (!proc.controls) { //not started yet: it starts with these
      Object.assign(proc.settings, changes);
      return changes.permissionMode;
    }
    let permissionMode: string | undefined;
    if (changes.permissionMode !== undefined && changes.permissionMode !== proc.settings.permissionMode) {
      if (changes.permissionMode === "bypassPermissions" && !proc.bypassAllowed)
        throw new Error("Claude Code is running for this conversation and wasn't started in bypassPermissions mode, so it can't switch to it now. Wait until it has finished (or stop it), then change the mode: the next turn starts in it");
      if (!proc.controls.setPermissionMode)
        throw new Error("Cannot change the permission mode of the running Claude Code");
      const response = await proc.controls.setPermissionMode((changes.permissionMode || "default") as PermissionMode);
      permissionMode = response?.mode !== undefined ? fromSdkMode(response.mode) : changes.permissionMode;
      proc.settings.permissionMode = permissionMode;
    }
    if (changes.model !== undefined && changes.model !== proc.settings.model) {
      if (!proc.controls.setModel)
        throw new Error("Cannot change the model of the running Claude Code");
      await proc.controls.setModel(changes.model || undefined);
      proc.settings.model = changes.model;
    }
    return permissionMode;
  }

  /** To ask the Claude Code that runs for the conversation (for a turn, or kept for its background tasks) for its MCP
      servers as they are now, and to change them. Null when none runs, or it can't tell */
  getMcpControls(convId: string): QueryControls & { mcpServerStatus: () => Promise<McpServerStatus[]> } | null {
    const controls = this.processes.get(convId)?.controls;
    if (!controls?.mcpServerStatus || this.processes.get(convId)!.input.closed)
      return null;
    return controls as QueryControls & { mcpServerStatus: () => Promise<McpServerStatus[]> };
  }

  /** You signed out of the MCP server `server` with the account of `configDir`: reconnect it in the other running
      Claude Codes of that account (not that of `exceptConvId`), which otherwise stay connected with a token that is
      no longer valid. Errors are ignored: without a sign-in, it can't connect */
  async dropMcpSignIn(server: string, configDir: string | undefined, exceptConvId?: string) {
    await Promise.all([...this.processes].map(async ([convId, proc]) => {
      const controls = proc.controls;
      if (convId === exceptConvId || proc.input.closed || !controls?.mcpServerStatus || !controls.reconnectMcpServer || this.conversations.get(convId)?.claudeConfigDir !== configDir)
        return;
      try {
        if ((await controls.mcpServerStatus()).find(s => s.name === server)?.status === "connected")
          await controls.reconnectMcpServer(server);
      } catch {
        //it needs a sign-in now, or stopped meanwhile
      }
    }));
  }

  /** Reconnect the MCP server `server` in every running Claude Code that has it but couldn't use it (it needed a
      sign-in, or failed): after you signed in to it, so they use it right away. Errors are ignored */
  async reconnectMcpServer(server: string) {
    await Promise.all([...this.processes.values()].map(async proc => {
      const controls = proc.controls;
      if (proc.input.closed || !controls?.mcpServerStatus || !controls.reconnectMcpServer)
        return;
      try {
        const status = (await controls.mcpServerStatus()).find(s => s.name === server)?.status;
        if (status === "needs-auth" || status === "failed")
          await controls.reconnectMcpServer(server);
      } catch {
        //it stopped meanwhile, or the server still can't be reached: the next turn tries again
      }
    }));
  }

  /** The SDK's permission callback: every tool call that needs a decision waits here for the user */
  private canUseTool(proc: ClaudeProcess): CanUseTool {
    return (toolName, input, options) => new Promise<PermissionResult>(resolve => {
      if (allowedTools.has(toolName)) //never ask: see allowedTools
        return resolve({ behavior: "allow", updatedInput: input });
      if (toolName === "Read" && proc.sentFiles.has(String(input.file_path))) //a file the user sent along
        return resolve({ behavior: "allow", updatedInput: input });
      const request = describeRequest(toolName, input, options);
      //The request belongs to the current turn. Claude Code may ask before we saw it continue by itself
      const live = this.current(proc).running ? this.current(proc) : this.continueTurn(proc);
      if (options.signal.aborted || live.abort?.signal.aborted)
        return resolve({ behavior: "deny", message: "The turn was interrupted.", interrupt: true });
      const cancel = () => {
        if (live.waiting.get(request.id)?.resolve === finish) {
          this.endRequest(live, request.id);
          resolve({ behavior: "deny", message: "The turn was interrupted.", interrupt: true });
        }
      };
      const finish = (result: PermissionResult) => {
        options.signal.removeEventListener("abort", cancel);
        resolve(result);
      };
      options.signal.addEventListener("abort", cancel, { once: true });
      live.waiting.set(request.id, { input, suggestions: options.suggestions ?? [], resolve: finish });
      this.changed(live, { requests: [...live.requests.filter(r => r.id !== request.id), request] }, true); //getChat hides pending questions
      this.emit("status");
      this.storeTurnState(live.convId);
      this.attention(live, "input", request.kind === "question" ? `Claude asks: ${request.questions[0]?.question ?? ""}` : request.title);
    });
  }

  private endRequest(live: LiveConversation, requestId: string) {
    live.waiting.delete(requestId);
    this.changed(live, { requests: live.requests.filter(r => r.id !== requestId) }, true);
    this.emit("status");
    this.storeTurnState(live.convId);
  }

  private changed(live: LiveConversation, update: Partial<LiveConversation>, transcriptChanged = false) {
    Object.assign(live, update);
    if (transcriptChanged)
      ++live.transcriptVersion;
    this.emit("live", live.convId);
  }

  /** Start Claude Code for the conversation, once its previous process (`previous`) has exited: two processes must
      never write to one transcript */
  private startProcess(options: StartTurnOptions, previous?: Promise<void>): ClaudeProcess {
    let exited = () => { };
    const proc: ClaudeProcess = {
      convId: options.convId,
      input: new MessageQueue,
      abort: new AbortController,
      backgroundTasks: [],
      state: undefined,
      resultReceived: false,
      resultLeftUnanswered: false,
      unanswered: new Set,
      sentFiles: new Set,
      closeTimer: null,
      exited: new Promise<void>(resolve => exited = resolve),
      settings: { permissionMode: options.permissionMode, model: options.model },
      controls: null,
      bypassAllowed: false
    };
    this.processes.set(options.convId, proc);
    void (async () => {
      await previous;
      await this.runProcess(proc, options);
    })().finally(exited);
    return proc;
  }

  private async runProcess(proc: ClaudeProcess, options: StartTurnOptions) {
    let failure = "";
    try {
      //The settings may have been changed while it waited for the previous process
      const { permissionMode, model } = proc.settings;
      const settings = await readSettings().catch(() => null);
      //register_blocker tells Claude which MCP tools a blocker check may use
      const checkMcpTools = settings?.blockerTools ?? [];
      proc.bypassAllowed = permissionMode === "bypassPermissions";
      //Claude's own task list, only with the setting claudeTasks (see claudetasks.ts)
      const taskTools = getTaskToolOptions(settings?.claudeTasks ?? defaultSettings.claudeTasks,
        { ...getClaudeEnv(options.claudeConfigDir), ...(settings?.promptSuggestions ?? defaultSettings.promptSuggestions ? getPromptSuggestionEnv(options.claudeConfigDir) : {}), CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" });
      const messages = this.query({
        prompt: proc.input,
        options: {
          cwd: options.cwd,
          additionalDirectories: options.additionalDirectories ?? [],
          resume: options.sessionId || undefined,
          includePartialMessages: true,
          promptSuggestions: settings?.promptSuggestions ?? defaultSettings.promptSuggestions,
          abortController: proc.abort,
          canUseTool: this.canUseTool(proc),
          /* Hooivork's own tools need no permission (see allowedTools). canUseTool alone isn't enough: in auto mode
             Claude Code's classifier decides before it would be asked, and can refuse them. Allow rules come first */
          allowedTools: [...allowedTools, ...hooivorkSkillRules],
          //Hooivork's own skills, eg. hooivork:about (see src/claude-plugin)
          plugins: [hooivorkClaudePlugin],
          //Also read the CLAUDE.md files in the additional directories, as Claude Code does for the folder it runs in
          env: taskTools.env,
          ...(taskTools.disallowedTools.length ? { disallowedTools: taskTools.disallowedTools } : {}),
          mcpServers: { [toolServerName]: createToolServer({ cwd: options.cwd, workspaceId: options.workspaceId, convId: proc.convId, archive: () => this.requestArchive(proc.convId), approveBlocker: () => this.approveBlocker(proc.convId), reportQuestion: question => this.reportOpenQuestion(proc.convId, question), runner: this, checkMcpTools }) },
          ...(model ? { model } : {}),
          /* Without it the thinking blocks have only a signature. Claude Code's own setting showThinkingSummaries
             isn't applied when it's passed in `settings`. Adaptive thinking is what the models use by default */
          ...(settings?.showThinking ? { thinking: { type: "adaptive" as const, display: "summarized" as const } } : {}),
          ...(permissionMode ? { permissionMode: permissionMode as PermissionMode } : {}),
          ...(proc.bypassAllowed ? { allowDangerouslySkipPermissions: true } : {})
        }
      });
      proc.controls = messages;
      for await (const msg of messages)
        await this.handleProcessMessage(proc, msg);
    } catch (e) {
      failure = (e as Error).message;
    } finally {
      proc.input.close();
      this.clearCloseTimer(proc);
      if (this.processes.get(proc.convId) === proc)
        this.processes.delete(proc.convId);
      if (proc.backgroundTasks.length) { //they ended with it (stopped, or Claude Code crashed)
        this.emit("live", proc.convId);
        this.emit("status");
      }
      const live = this.current(proc);
      if (live.running && live.abort === proc.abort) {
        if (failure && !proc.abort.signal.aborted && !live.stopped)
          this.changed(live, { error: failure });
        this.endTurn(live, proc);
      }
    }
  }

  /** The current turn of the process's conversation */
  private current(proc: ClaudeProcess): LiveConversation {
    return this.conversations.get(proc.convId)!;
  }

  private async handleProcessMessage(proc: ClaudeProcess, msg: SDKMessage) {
    let live = this.current(proc);
    if (msg.type === "system" && msg.subtype === "session_state_changed") {
      proc.state = msg.state;
      if (msg.state === "running" && !live.running)
        this.continueTurn(proc);
      else if (msg.state === "idle" && live.running && proc.resultReceived)
        this.endTurn(live, proc);
      return;
    }
    if (msg.type === "system" && msg.subtype === "status" && msg.permissionMode !== undefined) {
      //Claude Code changed its permission mode itself (eg. leaving plan mode): store what is in effect now
      const mode = fromSdkMode(msg.permissionMode);
      if (mode !== proc.settings.permissionMode) {
        proc.settings.permissionMode = mode;
        await this.recordPermissionMode(live, mode);
      }
    }
    if (msg.type === "system" && msg.subtype === "background_tasks_changed") {
      const background = msg.tasks.filter(job => !job.ambient).map(job => job.description);
      const changed = background.join("\n") !== proc.backgroundTasks.join("\n");
      proc.backgroundTasks = background;
      if (changed) {
        this.emit("live", proc.convId);
        this.emit("status");
      }
      if (!live.running)
        this.closeWhenDone(proc, this.continueGraceMs);
      return;
    }
    if (isCommandLifecycle(msg)) {
      if (msg.state === "started")
        this.takenIn(live, msg.command_uuid);
      else if (msg.state === "cancelled")
        this.dropQueued(proc, msg.command_uuid);
      return;
    }
    //Claude Code continues by itself (a background task ended), without telling its state
    if (!live.running && (msg.type === "assistant" || msg.type === "stream_event"))
      live = this.continueTurn(proc);
    await this.handleMessage(live, msg);
    if (msg.type === "result" && live.running) {
      //Older versions of Claude Code don't tell which messages a result answered: then it answered all of them
      const answered = (msg as { user_message_uuids?: string[] }).user_message_uuids;
      if (answered) {
        for (const uuid of answered) {
          proc.unanswered.delete(uuid);
          this.takenIn(live, uuid);
        }
      } else {
        proc.unanswered.clear();
      }
      if (proc.unanswered.size && live.stopped) {
        //Don't let Claude Code go on with the messages sent while the turn ran: the user stopped it
        this.endTurn(live, proc);
        proc.abort.abort();
      } else if (!proc.unanswered.size) {
        proc.resultLeftUnanswered = false;
        proc.resultReceived = true;
        if (proc.state === undefined || proc.state === "idle")
          this.endTurn(live, proc);
      } else {
        proc.resultLeftUnanswered = true;
      }
    }
  }

  /** Claude Code took in a message the user sent while the turn ran: in the turn, or as the next turn right after
      it. It's the prompt that is shown until Claude Code has written it to the transcript */
  private takenIn(live: LiveConversation, uuid: string) {
    const message = live.queued.find(queued => queued.id === uuid);
    if (!message || !live.running)
      return;
    live.queuedImages.delete(uuid);
    live.queuedFiles.delete(uuid);
    live.queuedInbox.delete(uuid);
    //An error or suggestion of the turn before it no longer applies
    this.changed(live, { queued: live.queued.filter(queued => queued !== message), prompt: message.text, error: "", suggestion: "" }, true);
  }

  /** Claude Code continues by itself, eg. because a background task ended: a new turn, without a prompt */
  private continueTurn(proc: ClaudeProcess): LiveConversation {
    const previous = this.current(proc);
    this.clearCloseTimer(proc);
    proc.resultReceived = false;
    proc.resultLeftUnanswered = false;
    const live: LiveConversation = {
      convId: proc.convId,
      workspaceId: previous.workspaceId,
      running: true,
      partial: "",
      partialThinking: "",
      activity: "Thinking…",
      error: "",
      prompt: "",
      queued: [],
      requests: [],
      transcriptVersion: previous.transcriptVersion + 1,
      suggestion: "",
      abort: proc.abort,
      waiting: new Map,
      stopped: false,
      finalText: "",
      queuedImages: new Map,
      queuedFiles: new Map,
      queuedInbox: new Map
    };
    this.conversations.set(proc.convId, live);
    this.emit("live", live.convId);
    this.emit("status");
    this.storeTurnState(live.convId, true);
    void this.setQuestion(live, null);
    return live;
  }

  /** The turn is over: Claude Code waits for the next message, or has exited */
  private endTurn(live: LiveConversation, proc: ClaudeProcess) {
    if (!live.running)
      return;
    for (const waiting of live.waiting.values()) //the SDK doesn't wait for them anymore
      waiting.resolve({ behavior: "deny", message: "The turn ended." });
    live.waiting.clear();
    proc.resultReceived = false;
    proc.resultLeftUnanswered = false;
    proc.unanswered.clear();
    const aborted = proc.abort.signal.aborted;
    //Messages sent while the turn ran that Claude Code didn't take in (it was stopped or failed) are dropped
    live.queuedImages.clear();
    live.queuedFiles.clear();
    live.queuedInbox.clear();
    this.changed(live, { running: false, partial: "", partialThinking: "", activity: "", queued: [], requests: [], abort: null }, true);
    this.emit("status");
    this.storeTurnState(live.convId);
    this.emit("turnEnded", live.workspaceId, live.convId);
    clearTimeout(live.titleTimer);
    void this.followTitle(live.convId);
    if (live.stopped || (aborted && !live.error)) {
      //the user stopped it, or it was removed or Hooivork is stopping: nothing to tell
    } else if (live.error) {
      this.attention(live, "error", `Error: ${live.error}`);
    } else if (live.openQuestion || (this.classify && live.finalText)) {
      void this.classifyTurn(live, this.classify, proc);
    } else {
      void this.archiveAfterTurn(live, proc).then(archived => archived || this.attentionDone(live));
    }
    this.closeWhenDone(proc, 0);
  }

  /** Close Claude Code's input, so it exits, once no background tasks run. After a turn right away; when the last
      background task ended while no turn runs, only after `graceMs`: Claude Code usually continues to tell about it */
  private closeWhenDone(proc: ClaudeProcess, graceMs: number) {
    this.clearCloseTimer(proc);
    if (proc.input.closed || proc.backgroundTasks.length > 0)
      return;
    if (graceMs <= 0) {
      proc.input.close();
      return;
    }
    proc.closeTimer = setTimeout(() => {
      proc.closeTimer = null;
      if (!this.current(proc).running && proc.backgroundTasks.length === 0)
        proc.input.close();
    }, graceMs);
    proc.closeTimer.unref();
  }

  private clearCloseTimer(proc: ClaudeProcess) {
    if (proc.closeTimer)
      clearTimeout(proc.closeTimer);
    proc.closeTimer = null;
  }

  /** Tell that the turn ended normally, with the start of Claude's final message */
  private attentionDone(live: LiveConversation) {
    const snippet = toSnippet(live.finalText);
    this.attention(live, "done", snippet ? `Done: ${snippet}` : "Done");
  }

  /** Emit "attention", unless a newer turn replaced this one */
  private attention(live: LiveConversation, kind: AttentionKind, text: string) {
    if (this.conversations.get(live.convId) === live)
      this.emit("attention", live.workspaceId, live.convId, { kind, text: toSnippet(text) } satisfies Attention);
  }

  /** Find out whether Claude's final message waits for the user, and store what it wants */
  private async classifyTurn(live: LiveConversation, classify: Classifier | null, proc: ClaudeProcess) {
    //A blocker proposal waits for you already (status Has a question: accept blocker ...). Claude's final message
    //usually asks you to accept it: don't store that as a question of its own
    const conv = findConversation(await readState(), live.convId);
    const proposal = conv && openBlockers(conv).find(b => b.state === "proposed");
    if (proposal) {
      if (!live.running && this.conversations.get(live.convId) === live)
        this.attention(live, "question", `Has a question: accept blocker ${proposal.summary}`);
      return;
    }
    let question = "";
    try {
      //What Claude reported itself (report_open_question) is exact: the classifier is only for turns without it
      const outcome = live.openQuestion ? { kind: "question", summary: live.openQuestion }
        : classify && live.finalText ? await classify(live.finalText, getClaudeEnv(live.claudeConfigDir))
        : { kind: "done", summary: "" };
      if (outcome.kind === "question") {
        question = outcome.summary || "Claude asks a question";
        await this.setQuestion(live, question);
      }
    } catch (e) {
      console.error(`Cannot determine what Claude wants after its turn: ${(e as Error).message}`);
    }
    if (live.running || this.conversations.get(live.convId) !== live)
      return; //the next turn started: this one's outcome is old news
    if (question)
      this.attention(live, "question", `Has a question: ${question}`);
    else if (!await this.archiveAfterTurn(live, proc)) //you asked to archive it: nothing to tell
      this.attentionDone(live);
  }

  /** Store or clear (null) what Claude wants after its last turn. Ignored if `live` isn't the latest turn anymore */
  private async setQuestion(live: LiveConversation, question: string | null) {
    try {
      if (question === null && !findConversation(await readState(), live.convId)?.question)
        return; //the usual case at the start of a turn: don't write the state file for nothing
      const changed = await updateState(state => {
        if (this.conversations.get(live.convId) !== live || (question !== null && live.running))
          return false;
        const conv = findConversation(state, live.convId);
        if (!conv || (conv.question ?? null) === question)
          return false;
        if (question === null)
          delete conv.question;
        else
          conv.question = question;
        return true;
      });
      if (changed)
        this.emit("status");
    } catch (e) {
      console.error(`Cannot store what Claude wants: ${(e as Error).message}`);
    }
  }

  /** Remember Claude's last text, see lastText */
  private noteReply(live: LiveConversation, content: unknown) {
    if (!Array.isArray(content))
      return;
    for (const block of content as Array<{ type?: string; text?: string }>)
      if (block.type === "text" && block.text?.trim())
        live.lastText = block.text.trim();
  }

  private async handleMessage(live: LiveConversation, msg: SDKMessage) {
    switch (msg.type) {
      case "system":
        if (msg.subtype === "init") {
          await this.recordSession(live, msg.session_id, msg.cwd);
          this.changed(live, {}, true);
        } else if (msg.subtype === "task_progress" && msg.last_tool_name && live.running && !live.stopped) {
          //A subagent used a tool: say so while Claude waits for it (Claude's own next step says what it does again)
          this.changed(live, { activity: `Agent “${msg.description}”: using ${msg.last_tool_name}…` });
        }
        break;
      case "stream_event": {
        const event = msg.event;
        if (event.type === "message_start")
          this.changed(live, { partial: "", partialThinking: "", activity: "Thinking…" });
        else if (event.type === "content_block_start" && event.content_block.type === "tool_use")
          this.changed(live, { activity: event.content_block.name });
        else if (event.type === "content_block_delta" && event.delta.type === "text_delta")
          this.changed(live, { partial: live.partial + event.delta.text, activity: "" });
        else if (event.type === "content_block_delta" && event.delta.type === "thinking_delta")
          this.changed(live, { partialThinking: live.partialThinking + event.delta.thinking });
        break;
      }
      case "assistant":
        if (!msg.parent_tool_use_id)
          this.noteReply(live, msg.message.content);
        //A complete block: it's in the transcript now, so stop showing it as partial
        this.changed(live, { partial: "", partialThinking: "" }, true);
        break;
      case "user":
        //Tool results came back, Claude continues. A subagent's results only change the transcript (its own)
        this.changed(live, msg.parent_tool_use_id ? {} : { activity: "Thinking…" }, true);
        break;
      case "result":
        //When Claude ended its turn without text after report_open_question, the result has none: its final message is
        //the text before the call
        live.finalText = msg.subtype === "success" && !msg.is_error ? msg.result || (live.openQuestion ? live.lastText ?? "" : "") : "";
        await recordContextWindows(msg.modelUsage);
        await this.recordContextWindow(live.convId, getResultContextWindow(msg.modelUsage));
        this.changed(live, msg.is_error && !live.stopped ? { error: msg.subtype === "success" ? "Error" : msg.subtype } : {}, true);
        break;
      case "prompt_suggestion":
        //Comes after the result, if at all. Logged, to see whether Claude Code sends them (it often holds them back)
        console.log(`Prompt suggestion for conversation ${live.convId}${live.stopped ? " (ignored: the turn was stopped)" : ""}: ${JSON.stringify(msg.suggestion.trim())}`);
        if (!live.stopped)
          this.changed(live, { suggestion: msg.suggestion.trim() });
        break;
    }
  }

  /** Remember the context window Claude Code reported, for the context meter (see contextstats.ts) */
  private async recordContextWindow(convId: string, contextWindow: number | undefined) {
    if (!contextWindow)
      return;
    try {
      if (findConversation(await readState(), convId)?.contextWindow === contextWindow)
        return;
      await updateState(state => {
        const conv = findConversation(state, convId);
        if (conv)
          conv.contextWindow = contextWindow;
      });
    } catch (e) {
      console.error(`Cannot store the conversation's context window: ${(e as Error).message}`);
    }
  }

  /** Name the conversation after Claude Code's title of its session, unless you gave it a name. Returns whether the
      name changed */
  async followTitle(convId: string): Promise<boolean> {
    return await this.applyTitle(convId) === "changed";
  }

  /** followTitle, telling whether there is nothing to follow (yet): "none" while Claude Code has no title for the
      session (or Hooivork doesn't know the session yet), "done" when there is one (or the name doesn't follow it) */
  private async applyTitle(convId: string): Promise<"none" | "done" | "changed"> {
    try {
      const conv = findConversation(await readState(), convId);
      if (!this.sessionTitle || !conv || conv.nameSetByUser)
        return "done";
      if (!conv.sessionId)
        return "none";
      const title = (await this.sessionTitle(conv.sessionId, conv.cwd, conv.claudeConfigDir))?.replace(/\s+/g, " ").trim();
      if (!title)
        return "none";
      const name = title.length > maxTitleLength ? `${title.slice(0, maxTitleLength - 1).trimEnd()}…` : title;
      return await updateState(state => {
        const found = findConversation(state, convId);
        if (!found || found.nameSetByUser || found.name === name)
          return "done";
        found.name = name;
        return "changed";
      });
    } catch (e) {
      console.error(`Cannot get Claude's title of the conversation: ${(e as Error).message}`);
      return "done";
    }
  }

  /** Claude Code writes its title for a session a few seconds into the first turn, not at its end: look for it
      while the turn runs, until there is one. endTurn looks once more, for a title Claude Code changed */
  private pollTitle(live: LiveConversation) {
    if (!this.sessionTitle)
      return;
    live.titleTimer = setTimeout(async () => {
      if (this.conversations.get(live.convId) !== live || !live.running)
        return;
      const result = await this.applyTitle(live.convId);
      if (result === "none" && this.conversations.get(live.convId) === live && live.running)
        this.pollTitle(live);
    }, this.titlePollMs);
    live.titleTimer.unref();
  }

  /** Store the permission mode Claude Code switched to by itself */
  private async recordPermissionMode(live: LiveConversation, mode: string) {
    try {
      await updateState(state => {
        const conv = findConversation(state, live.convId);
        if (!conv || (conv.permissionMode ?? "") === mode)
          return;
        if (mode)
          conv.permissionMode = mode;
        else
          delete conv.permissionMode;
      });
    } catch (e) {
      console.error(`Cannot store the permission mode: ${(e as Error).message}`);
    }
  }

  /** Store the session id Claude reports in the state file, with its working folder when the session is new. Claude
      Code keeps a session's transcript under the folder the session started in, and reports the folder it is in now
      (which changes when Claude cd's elsewhere): storing that later folder would lose the transcript */
  private async recordSession(live: LiveConversation, sessionId: string, cwd: string) {
    await updateState(state => {
      const conv = getConversation(state, live.workspaceId, live.convId);
      if (conv.sessionId === sessionId)
        return;
      conv.sessionId = sessionId;
      conv.cwd = cwd;
      touchWorkspace(getWorkspace(state, live.workspaceId));
    });
  }
}

/** Hooivork stores Claude Code's default permission mode as "" */
function fromSdkMode(mode: string) {
  return mode === "default" ? "" : mode;
}

/** Claude Code tells when it queues, starts and completes a message that was sent with a uuid. The SDK has no type
    for it */
function isCommandLifecycle(msg: SDKMessage): msg is SDKMessage & { command_uuid: string; state: string } {
  return (msg as { type: string }).type === "command_lifecycle";
}
