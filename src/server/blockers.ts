/* Blockers: what a conversation waits for (a reply on an issue, a pipeline, a time), checked by Hooivork on a schedule.

   You mark a conversation blocked with "/blocked <what>": Claude then registers the blocker with its
   register_blocker tool (tools.ts), with a short summary, self-contained instructions for the check and when to
   check. Claude can also propose one by itself; you accept it first. A check is a separate query() without the
   conversation's context (persistSession: false), in the conversation's folder, that may only read. It answers
   RESOLVED, BLOCKED or UNKNOWN. A resolved blocker makes the conversation Unblocked: you continue it yourself, Claude
   never does. After each scheduled check that finds it still blocked the interval doubles, up to a maximum; after a
   maximum number of checks the blocker stops.

   The blockers are stored with their conversation in workspaces.yml (state.ts), the history of their checks (every
   message of each check, as JSON lines) in the workspace's folder: conversations/<conversation id>.blockers/<blocker id>/.
   See "Blockers" in doc/conversations.md */

import type { CanUseTool, HookCallback, McpServerStatus, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { appendFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import * as path from "node:path";
import { blockerMinInterval } from "../shared/settings.ts";
import { toSnippet, type Attention } from "./attention.ts";
import { messagesToChatItems, renderUserText, type ChatItem, type TranscriptMessage } from "./chatmodel.ts";
import { getClaudeEnv } from "./claude.ts";
import type { ServerCommand } from "./commands.ts";
import { getBlockerDir, getBlockersDir } from "./config.ts";
import type { QueryFunction } from "./conversations.ts";
import { readOnlyToolNames } from "./mcptools.ts";
import { checkReadOnlyCommand, readOnlyCommandsSummary } from "./readonlycommands.ts";
import { readSettings } from "./settings.ts";
import { findConversation, findConversationWorkspace, readState, resolveWorkFolder, updateState, type Blocker, type BlockerTokens, type CheckOutcome, type Conversation, type HooivorkState, type Workspace } from "./state.ts";

/** Emits "changed" when blockers were added, changed or removed: the runner schedules its checks again */
export const blockerEvents = new EventEmitter;

const maxSummaryLength = 60;
const maxCheckPromptLength = 20_000;
const maxFindingLength = 600;
/** How long a check may take */
const checkTimeoutMs = 10 * 60_000;
/** At most this many steps (model calls) per check */
const checkMaxTurns = 40;
/** A blocker's first check may be at most this far away */
const maxFirstCheckDays = 366;
/** The interval of a check blocker when Claude doesn't give one, in minutes */
const defaultInterval = 15;

/** The built-in tools a check has. All but Bash and ToolSearch only read; Bash only runs the commands that read
    (checkHook). Other built-in tools aren't there at all */
const checkBuiltinTools = ["Read", "Grep", "Glob", "WebFetch", "WebSearch", "Bash", "ToolSearch"];
/** Of those, the ones that need no check of their input */
const checkReadingTools = new Set(checkBuiltinTools.filter(name => name !== "Bash"));

export const checkSystemPrompt = `You check whether a blocker of a coding task has been resolved. An AI coding assistant working on the task wrote the instructions below before it had to wait. You don't have its context: everything you need is in the instructions.

Find out the current situation by reading only: read files, run commands that only read, and use the tools you have to read issues, merge requests and pipelines (some may have to be loaded with ToolSearch first). The shell commands you may run: ${readOnlyCommandsSummary}. NEVER change anything: don't edit files, commit, push, comment, merge, deploy, or send messages. A tool or command you may not use is denied: don't try to get around that, try another way that only reads, or answer UNKNOWN.

Be quick: check what the instructions ask, nothing more.

End with your answer in exactly this form:
line 1: RESOLVED, BLOCKED or UNKNOWN
line 2 and further: what you found, in at most 3 short sentences, in the language of the instructions. For RESOLVED: what the assistant needs to know to continue (eg. what the reply says, the result of the pipeline).

RESOLVED: the condition in the instructions is met. BLOCKED: it isn't met yet. UNKNOWN: you couldn't find out (eg. no access, the page doesn't load).`;

/** The PreToolUse hook of a check: it decides about every tool call, before the permission rules and the user's
    settings (which can't allow more). It allows the tools that only read, Bash for the commands that only read
    (readonlycommands.ts), the MCP tools whose server marks them read-only (`readOnlyTools`, asked once, when the
    check first calls an MCP tool) and the other MCP tools the user opted in to (the setting blockerTools); it
    denies all others */
export function checkHook(optedIn: readonly string[], readOnlyTools: () => Promise<ReadonlySet<string>>): HookCallback {
  const optedInSet = new Set(optedIn);
  let readOnly: Promise<ReadonlySet<string>> | null = null;
  return async input => {
    if (input.hook_event_name !== "PreToolUse")
      return {};
    const name = input.tool_name;
    let refusal: string | null = null;
    if (name === "Bash") {
      const command = (input.tool_input as { command?: unknown } | undefined)?.command;
      refusal = typeof command === "string" ? checkReadOnlyCommand(command) : "No command";
      if (refusal)
        refusal = `${refusal}. A blocker check may only run ${readOnlyCommandsSummary}.`;
    } else if (!checkReadingTools.has(name) && !optedInSet.has(name)) {
      readOnly ??= readOnlyTools().catch(() => new Set<string>());
      if (!name.startsWith("mcp__") || !(await readOnly).has(name))
        refusal = `A blocker check may not use ${name}: only tools that read (MCP tools that their server marks read-only), and the MCP tools the user allowed for checks in Hooivork's settings${optedIn.length ? ` (${optedIn.join(", ")})` : ""}.`;
    }
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: refusal ? "deny" : "allow",
        permissionDecisionReason: refusal ?? "A blocker check may use this"
      }
    };
  };
}

const noTokens = (): BlockerTokens => ({ input: 0, output: 0, cacheRead: 0, cacheCreation: 0 });

export function newBlockerId() {
  return randomBytes(6).toString("hex");
}

/** A blocker that isn't over: proposed, checked, or resolved or stopped and waiting for you */
export function isOpen(blocker: Blocker) {
  return !blocker.handled;
}

/** The blockers of a conversation that aren't over */
export function openBlockers(conv: Conversation): Blocker[] {
  return (conv.blockers ?? []).filter(isOpen);
}

/** The text that continues a conversation after its blocker was resolved */
export function getContinueMessage(blocker: Blocker) {
  const finding = blocker.lastFinding?.trim();
  return `The blocker "${blocker.summary}" is resolved${finding ? `: ${finding}` : "."}\n\nContinue where you left off.`;
}

/** What /blocked sends to Claude instead: the instructions to register the blocker */
export function expandBlockedCommand(reason: string) {
  return `/blocked ${reason}

(Hooivork: the user marks this conversation as blocked. Call register_blocker now to register what it waits for, with a summary of a few words, and for a check self-contained instructions that tell exactly what to look at (URLs, ids, branches, folders) and when the blocker counts as resolved: the check runs without this conversation's context. Then end your turn with one short sentence; don't wait or poll yourself.)`;
}

/** The /blocked command (see hooivork.yaml): Claude registers the blocker, which is then checked right away instead
    of being a proposal. Refused without a reason */
export const blockedCommand: ServerCommand = ({ args, conversations }) => {
  if (!args)
    throw new Error("Say what the conversation waits for, eg. /blocked waiting for the pipeline of MR !123");
  return { run: turn => conversations.startTurn({ ...turn, prompt: expandBlockedCommand(args), blockerCommand: true }) };
};

function oneLine(text: string, max: number) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

function addMinutes(from: number, minutes: number) {
  return new Date(from + minutes * 60_000).toISOString();
}

export interface NewBlocker {
  summary: string;
  kind: "check" | "time";
  checkPrompt?: string;
  /** When to check first (a time blocker: when it's resolved): a date and time, or minutes from now. Without
      either: after one interval */
  firstCheckAt?: string;
  firstCheckInMinutes?: number;
  intervalMinutes?: number;
  maxIntervalMinutes?: number;
}

/** Find a blocker in the state, with its workspace and conversation */
export function findBlocker(state: HooivorkState, workspaceId: string, convId: string, blockerId: string): { workspace: Workspace; conv: Conversation; blocker: Blocker } {
  const workspace = state.workspaces.find(t => t.id === workspaceId);
  const conv = workspace?.conversations.find(c => c.id === convId);
  const blocker = conv?.blockers?.find(b => b.id === blockerId);
  if (!workspace || !conv || !blocker)
    throw new Error("This blocker no longer exists");
  return { workspace, conv, blocker };
}

/** Check what Claude gave for a new blocker and make it. `proposed`: Claude proposed it by itself */
export async function makeBlocker(input: NewBlocker, proposed: boolean, now = Date.now()): Promise<Blocker> {
  const settings = await readSettings();
  const summary = oneLine(String(input.summary ?? ""), maxSummaryLength);
  if (!summary)
    throw new Error("A blocker needs a summary of a few words, eg. 'wait for #3298'");
  const kind = input.kind === "time" ? "time" : "check";
  const checkPrompt = kind === "check" ? String(input.checkPrompt ?? "").trim() : "";
  if (kind === "check" && !checkPrompt)
    throw new Error("A check needs check_prompt: self-contained instructions that tell what to look at and when the blocker is resolved");
  if (checkPrompt.length > maxCheckPromptLength)
    throw new Error(`check_prompt is too long (at most ${maxCheckPromptLength} characters)`);
  const maxSetting = settings.blockerMaxInterval;
  const interval = Math.min(Math.max(Math.round(Number(input.intervalMinutes) || defaultInterval), blockerMinInterval), maxSetting);
  const maxInterval = Math.min(Math.max(Math.round(Number(input.maxIntervalMinutes) || maxSetting), interval), maxSetting);

  let first: number;
  if (input.firstCheckAt) {
    first = Date.parse(input.firstCheckAt);
    if (Number.isNaN(first))
      throw new Error(`first_check_at '${input.firstCheckAt}' is not a date and time (use ISO 8601 with a time zone, eg. 2026-12-03T09:00:00+01:00)`);
  } else if (input.firstCheckInMinutes !== undefined && Number.isFinite(Number(input.firstCheckInMinutes))) {
    first = now + Math.max(0, Number(input.firstCheckInMinutes)) * 60_000;
  } else if (kind === "time") {
    throw new Error("A time blocker needs first_check_at or first_check_in_minutes: the time it waits for");
  } else {
    first = now + interval * 60_000;
  }
  if (first > now + maxFirstCheckDays * 24 * 3600_000)
    throw new Error("The first check is too far away (at most a year)");
  first = Math.max(first, now);

  return {
    id: newBlockerId(),
    summary,
    kind,
    checkPrompt,
    state: proposed ? "proposed" : "active",
    created: new Date(now).toISOString(),
    nextCheck: new Date(first).toISOString(),
    interval,
    firstInterval: interval,
    maxInterval,
    checks: 0,
    checksSinceStart: 0,
    tokens: noTokens(),
    costUsd: 0
  };
}

/** Add a blocker to a conversation (Claude's register_blocker tool) */
export async function addBlocker(workspaceId: string, convId: string, input: NewBlocker, proposed: boolean): Promise<Blocker> {
  const blocker = await makeBlocker(input, proposed);
  await updateState(state => {
    const workspace = state.workspaces.find(t => t.id === workspaceId);
    const conv = workspace?.conversations.find(c => c.id === convId);
    if (!conv)
      throw new Error("This conversation no longer exists");
    if (workspace?.archived)
      throw new Error("This workspace is archived");
    if (conv.archived)
      throw new Error("This conversation is archived");
    (conv.blockers ??= []).push(blocker);
  });
  blockerEvents.emit("changed");
  return blocker;
}

/** Change a blocker. `update` throws to refuse */
async function changeBlocker(workspaceId: string, convId: string, blockerId: string, update: (blocker: Blocker, conv: Conversation) => void) {
  await updateState(state => {
    const { blocker, conv } = findBlocker(state, workspaceId, convId, blockerId);
    update(blocker, conv);
  });
  blockerEvents.emit("changed");
}

/** Accept a blocker Claude proposed: it is checked from now on. Its first check stays where Claude put it, unless that
    time has passed */
export async function acceptBlocker(workspaceId: string, convId: string, blockerId: string) {
  await changeBlocker(workspaceId, convId, blockerId, blocker => {
    if (blocker.state !== "proposed")
      throw new Error("This blocker isn't a proposal");
    blocker.state = "active";
    blocker.checksSinceStart = 0;
    if (Date.parse(blocker.nextCheck) < Date.now())
      blocker.nextCheck = new Date().toISOString();
  });
}

/** Check a stopped blocker again: as many checks as at the start, from its first interval */
export async function resumeBlocker(workspaceId: string, convId: string, blockerId: string) {
  await changeBlocker(workspaceId, convId, blockerId, blocker => {
    if (blocker.state !== "stopped")
      throw new Error("Only a stopped blocker can be resumed");
    blocker.state = "active";
    blocker.checksSinceStart = 0;
    blocker.interval = blocker.firstInterval;
    blocker.nextCheck = new Date().toISOString();
    delete blocker.ended;
    delete blocker.handled;
  });
}

/** Change what you may change of a blocker: its summary, the instructions of its check and its intervals */
export async function updateBlocker(workspaceId: string, convId: string, blockerId: string, changes: { summary?: string; checkPrompt?: string; intervalMinutes?: number; maxIntervalMinutes?: number }) {
  const { blockerMaxInterval } = await readSettings();
  await changeBlocker(workspaceId, convId, blockerId, blocker => {
    if (changes.summary !== undefined) {
      const summary = oneLine(changes.summary, maxSummaryLength);
      if (!summary)
        throw new Error("A blocker needs a summary");
      blocker.summary = summary;
    }
    if (changes.checkPrompt !== undefined && blocker.kind === "check") {
      const prompt = changes.checkPrompt.trim();
      if (!prompt)
        throw new Error("A check needs instructions");
      if (prompt.length > maxCheckPromptLength)
        throw new Error(`The instructions are too long (at most ${maxCheckPromptLength} characters)`);
      blocker.checkPrompt = prompt;
    }
    const minutes = (value: number, what: string) => {
      if (!Number.isInteger(value) || value < blockerMinInterval || value > blockerMaxInterval)
        throw new Error(`${what} must be a whole number of minutes from ${blockerMinInterval} to ${blockerMaxInterval}`);
      return value;
    };
    if (changes.intervalMinutes !== undefined) {
      blocker.firstInterval = minutes(changes.intervalMinutes, "The interval");
      blocker.interval = Math.min(blocker.interval, blocker.firstInterval);
    }
    if (changes.maxIntervalMinutes !== undefined)
      blocker.maxInterval = minutes(changes.maxIntervalMinutes, "The longest interval");
    if (blocker.maxInterval < blocker.firstInterval)
      throw new Error("The longest interval can't be shorter than the interval");
    blocker.interval = Math.min(Math.max(blocker.interval, blocker.firstInterval), blocker.maxInterval);
  });
}

/** Remove a blocker (rejecting a proposal is removing it), with the history of its checks */
export async function removeBlocker(workspaceId: string, convId: string, blockerId: string) {
  await changeBlocker(workspaceId, convId, blockerId, (blocker, conv) => {
    conv.blockers = conv.blockers!.filter(b => b !== blocker);
    if (!conv.blockers.length)
      delete conv.blockers;
  });
  await rm(getBlockerDir(workspaceId, convId, blockerId), { recursive: true, force: true });
}

/** You handled what the blockers of a conversation want from you: the resolved and stopped ones are over, and with
    `rejectProposals` the proposals are removed. When you send a message (without rejecting) and when you dismiss
    the conversation (rejecting). Returns whether anything changed */
export async function handleBlockers(convId: string, rejectProposals: boolean): Promise<boolean> {
  const conv = findConversation(await readState(), convId);
  const needed = (c: Conversation | undefined) => openBlockers(c ?? {} as Conversation).some(b => b.state === "resolved" || b.state === "stopped" || (rejectProposals && b.state === "proposed"));
  if (!needed(conv))
    return false; //don't write the state file for nothing
  const removed: Array<{ workspaceId: string; blockerId: string }> = [];
  await updateState(state => {
    const found = findConversation(state, convId);
    const workspace = findConversationWorkspace(state, convId);
    if (!found || !workspace || !found.blockers)
      return;
    const now = new Date().toISOString();
    for (const blocker of found.blockers)
      if (!blocker.handled && (blocker.state === "resolved" || blocker.state === "stopped"))
        blocker.handled = now;
    if (rejectProposals) {
      for (const blocker of found.blockers.filter(b => b.state === "proposed"))
        removed.push({ workspaceId: workspace.id, blockerId: blocker.id });
      found.blockers = found.blockers.filter(b => b.state !== "proposed");
      if (!found.blockers.length)
        delete found.blockers;
    }
  });
  for (const { workspaceId, blockerId } of removed)
    await rm(getBlockerDir(workspaceId, convId, blockerId), { recursive: true, force: true });
  blockerEvents.emit("changed");
  return true;
}

/** One check in a blocker's history */
export interface CheckRecord {
  /** The name of its file without .jsonl: when it started */
  id: string;
  started: string;
  /** You asked for it (Check now) */
  manual: boolean;
  model: string;
  outcome: CheckOutcome | "running";
  finding: string;
  tokens: BlockerTokens;
  costUsd: number;
  durationMs: number;
}

/** The lines Hooivork writes in a check's file, before and after the SDK's messages */
interface CheckHeader {
  type: "hooivork.check";
  started: string;
  manual: boolean;
  model: string;
  prompt: string;
}

interface CheckFooter {
  type: "hooivork.outcome";
  outcome: CheckOutcome;
  finding: string;
  tokens: BlockerTokens;
  costUsd: number;
  durationMs: number;
}

const checkIdPattern = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/;

function checkIdOf(date: Date) {
  return date.toISOString().replace(/[:.]/g, "-");
}

async function readLines(file: string): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(file, "utf8");
  return text.split("\n").filter(Boolean).flatMap(line => {
    try {
      return [JSON.parse(line) as Record<string, unknown>];
    } catch {
      return []; //cut off by a crash
    }
  });
}

/** The checks in a blocker's history, newest first */
export async function listChecks(workspaceId: string, convId: string, blockerId: string): Promise<CheckRecord[]> {
  const dir = getBlockerDir(workspaceId, convId, blockerId);
  let files: string[];
  try {
    files = (await readdir(dir)).filter(name => name.endsWith(".jsonl") && checkIdPattern.test(name.slice(0, -6)));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      return [];
    throw e;
  }
  const records = await Promise.all(files.sort().reverse().map(async (name): Promise<CheckRecord> => {
    const lines = await readLines(path.join(dir, name)).catch(() => []);
    const header = lines.find(line => line.type === "hooivork.check") as CheckHeader | undefined;
    const footer = lines.find(line => line.type === "hooivork.outcome") as CheckFooter | undefined;
    return {
      id: name.slice(0, -6),
      started: header?.started ?? "",
      manual: Boolean(header?.manual),
      model: header?.model ?? "",
      outcome: footer?.outcome ?? "running",
      finding: footer?.finding ?? "",
      tokens: footer?.tokens ?? noTokens(),
      costUsd: footer?.costUsd ?? 0,
      durationMs: footer?.durationMs ?? 0
    };
  }));
  return records;
}

/** One check as chat items: the instructions, what the check did, and its outcome */
export async function readCheck(workspaceId: string, convId: string, blockerId: string, checkId: string, folders: readonly string[]): Promise<ChatItem[]> {
  if (!checkIdPattern.test(checkId))
    throw new Error(`Invalid check id '${checkId}'`);
  const lines = await readLines(path.join(getBlockerDir(workspaceId, convId, blockerId), `${checkId}.jsonl`));
  const header = lines.find(line => line.type === "hooivork.check") as CheckHeader | undefined;
  const footer = lines.find(line => line.type === "hooivork.outcome") as CheckFooter | undefined;
  const messages = lines.filter(line => line.type === "assistant" || line.type === "user") as unknown as TranscriptMessage[];
  return [
    ...header?.prompt ? [{ key: "prompt", role: "user" as const, html: renderUserText(header.prompt) }] : [],
    ...messagesToChatItems(messages, new Set, folders),
    { key: "outcome", role: "notice" as const, html: footer ? `<span class="tool__name">${footer.outcome.toUpperCase()}</span> ${renderUserText(footer.finding)}` : "The check hasn't ended (or was cut off)" }
  ];
}

/** Keep the files of the newest `keep` checks of a blocker */
async function pruneChecks(dir: string, keep: number) {
  const files = (await readdir(dir).catch(() => [] as string[])).filter(name => name.endsWith(".jsonl")).sort();
  for (const name of files.slice(0, Math.max(files.length - keep, 0)))
    await rm(path.join(dir, name), { force: true });
}

/** Parse the check's final message: the outcome on the first line that is only RESOLVED, BLOCKED or UNKNOWN, and the
    finding after it. Anything else is unknown */
export function parseCheckAnswer(answer: string): { outcome: CheckOutcome; finding: string } {
  const lines = answer.trim().split("\n");
  for (let i = 0; i < lines.length; ++i) {
    const word = lines[i].replace(/[^A-Za-z]/g, "").toUpperCase();
    if (word === "RESOLVED" || word === "BLOCKED" || word === "UNKNOWN") {
      const finding = oneLine(lines.slice(i + 1).join(" "), maxFindingLength);
      return { outcome: word === "RESOLVED" ? "resolved" : word === "BLOCKED" ? "blocked" : "unknown", finding };
    }
  }
  return { outcome: "unknown", finding: oneLine(`The check gave no clear answer: ${toSnippet(answer, 300)}`, maxFindingLength) };
}

export interface BlockerRunnerOptions {
  /** The SDK's query(), or a fake one in the tests */
  query?: QueryFunction;
  checkTimeoutMs?: number;
}

/** What a check does for a conversation, to see in its folder */
interface CheckTarget {
  workspaceId: string;
  convId: string;
  blocker: Blocker;
  cwd: string;
  additionalDirectories: string[];
  /** The configuration folder of the conversation's account, see Conversation.claudeConfigDir */
  claudeConfigDir?: string;
}

/** Runs the checks of the blockers on their schedule, and when you ask (checkNow).

    Emits "status" when a check starts or ends (the lists show "Checking…"), "unblocked" (workspaceId, convId) when a
    blocker was resolved or stopped (the conversation becomes unread, see unread.ts), and "attention" (workspaceId,
    convId, Attention) then, for a notification */
export class BlockerRunner extends EventEmitter {
  private query: QueryFunction;
  private checkTimeoutMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The blockers being checked now, by id, with what stops their check */
  private running = new Map<string, AbortController>();
  private started = false;
  private closed = false;
  private onChanged = () => this.reschedule();

  constructor(options: BlockerRunnerOptions = {}) {
    super();
    this.query = options.query ?? sdkQuery as QueryFunction;
    this.checkTimeoutMs = options.checkTimeoutMs ?? checkTimeoutMs;
  }

  /** Start checking on schedule. Checks that were due while the backend didn't run, run now (once each) */
  start() {
    if (this.started)
      return;
    this.started = true;
    blockerEvents.on("changed", this.onChanged);
    this.reschedule();
  }

  close() {
    this.closed = true;
    blockerEvents.off("changed", this.onChanged);
    if (this.timer)
      clearTimeout(this.timer);
    this.timer = null;
    for (const abort of this.running.values())
      abort.abort();
  }

  isChecking(blockerId: string) {
    return this.running.has(blockerId);
  }

  /** Set the timer for the next due check, and run those that are due */
  reschedule() {
    if (!this.started || this.closed)
      return;
    void (async () => {
      try {
        const state = await readState();
        const now = Date.now();
        let next = Infinity;
        for (const workspace of state.workspaces)
          for (const conv of workspace.conversations)
            for (const blocker of conv.blockers ?? []) {
              if (blocker.state !== "active" || this.running.has(blocker.id) || conv.archived || workspace.archived)
                continue;
              const due = Date.parse(blocker.nextCheck);
              if (due <= now)
                void this.check(workspace.id, conv.id, blocker.id, false);
              else
                next = Math.min(next, due);
            }
        if (this.timer)
          clearTimeout(this.timer);
        this.timer = null;
        if (next < Infinity && !this.closed) {
          //setTimeout can't wait longer than about 24 days; checking again after an hour is cheap
          this.timer = setTimeout(() => this.reschedule(), Math.min(next - now + 50, 3600_000));
          this.timer.unref();
        }
      } catch (e) {
        console.error(`Cannot schedule the checks of the blockers: ${(e as Error).message}`);
      }
    })();
  }

  /** Check a blocker now, outside its schedule. It runs in the background; the lists show it's being checked */
  async checkNow(workspaceId: string, convId: string, blockerId: string) {
    const { blocker } = findBlocker(await readState(), workspaceId, convId, blockerId);
    if (blocker.state !== "active")
      throw new Error("Only a blocker that is being checked can be checked now");
    if (blocker.kind === "time")
      throw new Error("This blocker waits for a time: there is nothing to check");
    if (this.running.has(blockerId))
      throw new Error("This blocker is being checked already");
    void this.check(workspaceId, convId, blockerId, true);
  }

  /** Run one check and store what it found. `manual`: you asked for it, it doesn't change the schedule */
  async check(workspaceId: string, convId: string, blockerId: string, manual: boolean) {
    if (this.running.has(blockerId) || this.closed)
      return;
    const abort = new AbortController;
    this.running.set(blockerId, abort);
    this.emit("status");
    try {
      const target = await this.getTarget(workspaceId, convId, blockerId);
      if (!target || target.blocker.state !== "active")
        return;
      const settings = await readSettings();
      const result = target.blocker.kind === "time"
        ? { outcome: "resolved" as const, finding: `It is ${new Date().toLocaleString()}.`, tokens: noTokens(), costUsd: 0, durationMs: 0 }
        : await this.runCheck(target, settings.blockerModel, settings.blockerTools, manual, abort);
      if (target.blocker.kind === "check")
        await pruneChecks(getBlockerDir(workspaceId, convId, blockerId), settings.blockerMaxChecks).catch(() => { });
      if (abort.signal.aborted && this.closed)
        return; //the backend stops: the check runs again after the restart
      await this.record(workspaceId, convId, blockerId, result, manual, settings.blockerMaxChecks, settings.blockerMaxInterval);
    } catch (e) {
      console.error(`Cannot check blocker ${blockerId}: ${(e as Error).message}`);
    } finally {
      this.running.delete(blockerId);
      this.emit("status");
      this.reschedule();
    }
  }

  /** The blocker with the folders its check runs in: the conversation's, and the other folders of its workspace */
  private async getTarget(workspaceId: string, convId: string, blockerId: string): Promise<CheckTarget | null> {
    let found;
    try {
      found = findBlocker(await readState(), workspaceId, convId, blockerId);
    } catch {
      return null; //removed meanwhile
    }
    const { workspace, conv, blocker } = found;
    const additionalDirectories: string[] = [];
    let cwd = conv.cwd || conv.startFolder;
    for (const folder of workspace.folders) {
      try {
        const resolved = await resolveWorkFolder(folder);
        if (!cwd)
          cwd = resolved;
        else if (resolved !== cwd && !additionalDirectories.includes(resolved))
          additionalDirectories.push(resolved);
      } catch {
        //left out, as for the conversation itself
      }
    }
    return { workspaceId, convId, blocker, cwd, additionalDirectories, claudeConfigDir: conv.claudeConfigDir };
  }

  /** Run the check's query(), writing every message to the check's file */
  private async runCheck(target: CheckTarget, model: string, optedIn: readonly string[], manual: boolean, abort: AbortController): Promise<CheckFooter> {
    const dir = getBlockerDir(target.workspaceId, target.convId, target.blocker.id);
    await mkdir(dir, { recursive: true });
    const startedAt = new Date();
    const file = path.join(dir, `${checkIdOf(startedAt)}.jsonl`);
    const write = (line: object) => appendFile(file, JSON.stringify(line) + "\n");
    const prompt = `<blocker>${target.blocker.summary}</blocker>\n\n<instructions>\n${target.blocker.checkPrompt}\n</instructions>\n\nThe time now: ${startedAt.toString()}`;
    await write({ type: "hooivork.check", started: startedAt.toISOString(), manual, model, prompt } satisfies CheckHeader);

    const timer = setTimeout(() => abort.abort(), this.checkTimeoutMs);
    const deny: CanUseTool = async () => ({ behavior: "deny", message: "A blocker check may only use tools that read without asking." });
    let footer: CheckFooter;
    try {
      let answer = "";
      let resultError = "";
      let tokens = noTokens();
      let costUsd = 0;
      //The MCP tools of the check's servers that only read, as their servers say: asked from the check's own Claude Code
      const readOnlyTools = async () => {
        const status = (messages as { mcpServerStatus?: () => Promise<McpServerStatus[]> }).mcpServerStatus;
        return new Set(status ? readOnlyToolNames(await status.call(messages)) : []);
      };
      const messages = this.query({
        prompt,
        options: {
          cwd: target.cwd,
          additionalDirectories: target.additionalDirectories,
          model,
          systemPrompt: checkSystemPrompt,
          //Only these built-in tools; MCP tools only those the hook allows
          tools: checkBuiltinTools,
          hooks: { PreToolUse: [{ hooks: [checkHook(optedIn, readOnlyTools)] }] },
          //Anything the hook didn't decide (it decides everything) is denied, nobody is asked
          permissionMode: "dontAsk",
          canUseTool: deny,
          //The user's MCP servers (eg. GitLab). Their allow rules don't matter: the hook comes first
          settingSources: ["user", "project", "local"],
          persistSession: false,
          maxTurns: checkMaxTurns,
          env: getClaudeEnv(target.claudeConfigDir),
          abortController: abort
        }
      });
      for await (const msg of messages as AsyncIterable<SDKMessage>) {
        if (msg.type === "stream_event")
          continue;
        await write(msg);
        if (msg.type === "result") {
          const usage = msg.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | undefined;
          tokens = {
            input: usage?.input_tokens ?? 0,
            output: usage?.output_tokens ?? 0,
            cacheRead: usage?.cache_read_input_tokens ?? 0,
            cacheCreation: usage?.cache_creation_input_tokens ?? 0
          };
          costUsd = msg.total_cost_usd ?? 0;
          if (msg.subtype === "success" && !msg.is_error)
            answer = msg.result;
          else
            resultError = msg.subtype === "success" ? "The check failed" : `The check failed: ${msg.subtype}`;
        }
      }
      const parsed = resultError ? { outcome: "error" as const, finding: resultError } : parseCheckAnswer(answer);
      footer = { type: "hooivork.outcome", ...parsed, tokens, costUsd, durationMs: Date.now() - startedAt.getTime() };
    } catch (e) {
      const message = abort.signal.aborted && !this.closed ? "The check took too long and was stopped" : (e as Error).message;
      footer = { type: "hooivork.outcome", outcome: "error", finding: oneLine(message, maxFindingLength), tokens: noTokens(), costUsd: 0, durationMs: Date.now() - startedAt.getTime() };
    } finally {
      clearTimeout(timer);
    }
    await write(footer).catch(() => { });
    return footer;
  }

  /** Store the outcome of a check, and schedule the next one */
  private async record(workspaceId: string, convId: string, blockerId: string, result: Omit<CheckFooter, "type">, manual: boolean, maxChecks: number, maxIntervalSetting: number) {
    const ended = await updateState(state => {
      let blocker: Blocker;
      try {
        blocker = findBlocker(state, workspaceId, convId, blockerId).blocker;
      } catch {
        return null; //removed meanwhile
      }
      const now = Date.now();
      blocker.checks += 1;
      blocker.checksSinceStart += 1;
      blocker.tokens = {
        input: blocker.tokens.input + result.tokens.input,
        output: blocker.tokens.output + result.tokens.output,
        cacheRead: blocker.tokens.cacheRead + result.tokens.cacheRead,
        cacheCreation: blocker.tokens.cacheCreation + result.tokens.cacheCreation
      };
      blocker.costUsd += result.costUsd;
      blocker.lastCheck = new Date(now).toISOString();
      blocker.lastOutcome = result.outcome;
      blocker.lastFinding = result.finding;
      if (blocker.state !== "active")
        return null; //you changed it meanwhile (eg. it was resolved by another check)
      if (result.outcome === "resolved") {
        blocker.state = "resolved";
        blocker.ended = blocker.lastCheck;
        return blocker;
      }
      if (!manual) {
        blocker.nextCheck = addMinutes(now, blocker.interval);
        blocker.interval = Math.min(blocker.interval * 2, blocker.maxInterval, maxIntervalSetting);
      }
      if (blocker.checksSinceStart >= maxChecks) {
        blocker.state = "stopped";
        blocker.ended = blocker.lastCheck;
        return blocker;
      }
      return null;
    });
    if (!ended)
      return;
    blockerEvents.emit("changed");
    this.emit("unblocked", workspaceId, convId);
    const text = ended.state === "resolved"
      ? `Unblocked: ${ended.summary}${ended.lastFinding ? ` (${ended.lastFinding})` : ""}`
      : `Blocker stopped after ${ended.checksSinceStart} checks: ${ended.summary}`;
    this.emit("attention", workspaceId, convId, { kind: ended.state === "resolved" ? "unblocked" : "error", text: toSnippet(text) } satisfies Attention);
  }
}

/** Remove the history of a conversation's blockers (when the conversation is removed) */
export async function removeBlockerHistory(workspaceId: string, convId: string) {
  await rm(getBlockersDir(workspaceId, convId), { recursive: true, force: true });
}
