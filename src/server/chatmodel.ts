/* Converts a Claude session transcript into chat items for the chat pane */

import { getSessionMessages, getSubagentMessages, listSubagents } from "./accounts.ts";
import MarkdownIt from "markdown-it";
import type { ToolCallInfo } from "../shared/toolgroups.ts";
import { addFileLinkRules, resolveFileRef, type FileLinkEnv } from "./filelinks.ts";
import { imageTypes } from "./imagetool.ts";
import { openQuestionToolName, showImageToolName, showPageToolName } from "./tools.ts";
import { getOwnHosts } from "./config.ts";
import { getPageInfo, type PageInfo } from "../shared/pages.ts";
import { loadModels } from "./models.ts";
import { getAppliedResumes, getConversationSessions, parseResumePrompt, type ConversationSession, type StoredUsage, type SummaryResume } from "./summaryresume.ts";
import { getContextStats } from "./contextstats.ts";
import { getPatchDiff, getToolDiff, renderDiffStat, renderToolDiff } from "./tooldiff.ts";
import { readEditPatches, type EditPatches } from "./editpatches.ts";
import { getCompactionSummary, joinHistory, readCompactedHistory, type Compaction } from "./compaction.ts";
import { parseConversationMessages, splitAddedBlocks, type MessagePart, type SentConversationMessage } from "./inbox.ts";

export interface ChatItem {
  key: string;
  /** "image": images Claude showed (show_image), "page": a web page Claude embedded (show_page), "userimage": images
      the user sent along with a message, "message": a message from another conversation that the user sent along with
      theirs (see inbox.ts), "summary":
      the summary a session started from after /resume-after-summary, or went on from after Claude Code compacted it,
      as one step to open (see renderSummaryStep and renderCompactionStep),
      "thinking": the summary of Claude's thinking, shown only with the setting showThinking */
  role: "user" | "userimage" | "message" | "assistant" | "tool" | "image" | "page" | "question" | "notice" | "summary" | "thinking";
  /** Rendered HTML. Safe to insert: markdown is rendered with raw HTML disabled, other text is escaped */
  html: string;
  /** For a message the user typed (role "user"): the id of its transcript entry, to fork the conversation from (see
      findForkPoint) */
  messageId?: string;
  /** For a tool call (role "tool"): which tool, and whether it failed. Used to group tool calls (shared/toolgroups.ts) */
  tool?: ToolCallInfo;
  /** For a page (role "page"): what the chat shows in its frame. Its `html` is a static card with a link, for where
      no frame is shown (the log, the blocker dialog) */
  page?: PageInfo;
  /** For a tool call (roles "tool" and "question"), and the page of a show_page call: its id (eg. "toolu_…"), so a link can lead to it (see the anchor
      in shared/links.ts) */
  toolUseId?: string;
  /** For a call of the Agent tool (role "tool") whose subagent has a transcript: what the subagent did. Its `html` is
      then only the call's line, the chat shows the subagent's items below it */
  subagent?: SubagentInfo;
}

/** What a subagent did, for the Agent call that started it */
export interface SubagentInfo {
  /** "running": it works (also in the background, after the call returned). "stopped": it hadn't finished when Claude
      Code stopped (eg. the turn was stopped) */
  status: "running" | "done" | "failed" | "stopped";
  /** The subagent's own chat items: the prompt it got, its text, thinking and tool calls (again with `subagent` for
      the subagents it started). None of them has a `messageId`: a subagent's messages can't be forked from */
  items: ChatItem[];
}

/** Claude Code's tools that start a subagent ("Task" in older versions) */
const agentToolNames = new Set(["Agent", "Task"]);

/** The subagents of a session, for messagesToChatItems */
export interface Subagents {
  /** The messages of each subagent's transcript, by the id of the Agent call that started it */
  byCall: ReadonlyMap<string, readonly TranscriptMessage[]>;
  /** Whether Claude Code runs for the conversation (see ConversationRunner.isActive). Without it, a subagent that
      didn't finish was stopped */
  active: boolean;
}

const noSubagents: Subagents = { byCall: new Map, active: false };

/** Claude's built-in tool for asking the user questions (see toolrequests.ts) */
export const askUserQuestionToolName = "AskUserQuestion";

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: false });
addFileLinkRules(markdown);
//Web links open in a new tab, not in place of Hooivork. Links to conversations are handled by the UI (client/links.ts)
const renderLinkOpen = markdown.renderer.rules.link_open!;
markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  if (/^https?:/i.test(String(tokens[idx].attrGet("href") ?? ""))) {
    tokens[idx].attrSet("target", "_blank");
    tokens[idx].attrSet("rel", "noopener noreferrer");
  }
  return renderLinkOpen(tokens, idx, options, env, self);
};

/** `folders`: the conversation's work folders, to resolve links to files in them (see filelinks.ts). Without them a
    link without a scheme isn't a link */
export function renderMarkdown(text: string, folders: readonly string[] = []) {
  return markdown.render(text, { folders } satisfies FileLinkEnv);
}

export function escapeHTML(text: string) {
  return text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

export function renderUserText(text: string) {
  return escapeHTML(text.trim()).replaceAll("\n", "<br>");
}

type ContentBlock = {
  type: string;
  text?: string;
  /** A thinking block's text: a summary, and only if Claude Code asked for one (see "Thinking" in doc/conversations.md) */
  thinking?: string;
  is_error?: boolean;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string | ContentBlock[];
  source?: { type?: string; media_type?: string; data?: string };
};

const imageMimeTypes = new Set(Object.values(imageTypes));

/** Whether a block is an image that can be shown. The data comes from the transcript, so it is checked before it
    goes into an attribute */
function isShowableImage(block: ContentBlock) {
  return block.type === "image"
    && block.source?.type === "base64"
    && imageMimeTypes.has(block.source.media_type ?? "")
    && /^[A-Za-z0-9+/]+={0,2}$/.test(block.source.data ?? "");
}

function renderImage(block: ContentBlock) {
  return `<img src="data:${block.source!.media_type};base64,${block.source!.data}" alt="">`;
}

/** The images (and caption) of a show_image result as HTML, or "" if it has none */
export function renderImageResult(content: ContentBlock["content"]): string {
  if (!Array.isArray(content))
    return "";
  const images = content.filter(isShowableImage);
  if (!images.length)
    return "";
  const caption = content.filter(block => block.type === "text" && block.text?.trim()).map(block => block.text!.trim()).join("\n");
  return `<figure class="chat-image">${images.map(renderImage).join("")}`
    + (caption ? `<figcaption>${renderUserText(caption)}</figcaption>` : "")
    + `</figure>`;
}

/** The card of a page shown with show_page, where no frame is shown: its title and origin, linking to it */
export function renderPageCard(page: PageInfo) {
  return `<div class="chat-page-card"><a href="${escapeHTML(page.url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(page.title)}</a>`
    + ` <span class="chat-page-card__origin">${escapeHTML(page.origin)}</span></div>`;
}

/** One line describing a tool call, eg "Bash: npm test" */
function describeToolUse(name: string, input: Record<string, unknown> = {}) {
  //Claude's task list: what the task is, or which one changes and how
  const task = name === "TaskCreate" ? input.subject
    : name === "TaskUpdate" || name === "TaskGet" ? [`#${String(input.taskId ?? "")}`, input.status, input.subject].filter(part => typeof part === "string" && part).join(" ")
    : undefined;
  const detail = task ?? input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query ?? input.description ?? input.prompt;
  const text = typeof detail === "string" ? detail : Object.keys(input).length ? JSON.stringify(input) : "";
  const short = text.length > 200 ? text.slice(0, 200) + "…" : text;
  return `<span class="tool__name">${escapeHTML(name)}</span>${short ? ` <code>${escapeHTML(short)}</code>` : ""}`;
}

/** The tools whose `file_path` is the file they change, named in the summary of a group of tool calls */
const editTools = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/** How much of a tool's result is shown when you expand its call */
export const maxResultLines = 20;
export const maxResultChars = 3000;

/** The start of a tool's result, escaped, with a note on what was left out */
export function renderToolResult(text: string) {
  const lines = text.replace(/\s+$/, "").split("\n");
  let shown = lines.slice(0, maxResultLines).join("\n");
  if (shown.length > maxResultChars)
    shown = shown.slice(0, maxResultChars) + "…";
  const hiddenLines = lines.length - Math.min(lines.length, maxResultLines);
  return `<pre class="tool__result">${escapeHTML(shown)}</pre>`
    + (hiddenLines ? `<div class="tool__more">${hiddenLines === 1 ? "1 more line" : `${hiddenLines} more lines`}</div>` : "");
}

/** A tool call: its line, and once its result is known, that result below it in a <details> you can expand. An edit
    call (`diff`, see tooldiff.ts) shows its diff instead, also while it waits for its result, unless it failed: then
    the error is shown, as nothing was changed */
function renderToolCall(line: string, result?: { text: string; failed: boolean }, diff?: string) {
  if (diff && !result?.failed)
    return `<details class="tool__call"><summary>${line}</summary>${diff}</details>`;
  if (!result)
    return line;
  const failed = result.failed ? ` <span class="tool__failed">failed</span>` : "";
  if (!result.text.trim())
    return line + failed;
  return `<details class="tool__call"><summary>${line}${failed}</summary>${renderToolResult(result.text)}</details>`;
}

/** Claude's thinking: one line with its start, the whole text when you open it */
export function renderThinking(text: string, folders: readonly string[] = []) {
  const firstLine = text.trim().split("\n", 1)[0];
  return `<details class="chat-thinking"><summary><span class="chat-thinking__label">Thinking</span> <span class="chat-thinking__preview">${escapeHTML(firstLine)}</span></summary>`
    + `<div class="chat-thinking__text">${renderMarkdown(text.trim(), folders)}</div></details>`;
}

/** Claude's questions (AskUserQuestion), as they were asked */
export function renderQuestions(input: Record<string, unknown> = {}) {
  const questions = Array.isArray(input.questions) ? input.questions as Array<Record<string, unknown>> : [];
  return `<div class="chat-question">`
    + questions.map(q => `<p>${typeof q?.header === "string" && q.header ? `<span class="chat-question__header">${escapeHTML(q.header)}</span> ` : ""}${escapeHTML(String(q?.question ?? ""))}</p>`).join("")
    + `</div>`;
}

/** The text of a tool result */
function getResultText(content: ContentBlock["content"]) {
  return typeof content === "string" ? content : (content ?? []).filter(block => block.type === "text").map(block => block.text ?? "").join("\n");
}

/** A message in the user's role that the user didn't type, eg. a background task's notification. Claude Code
    marks these with an `origin` (not in the SDK's SessionMessage type, but present on the transcript entries) */
export function isNotFromUser(msg: object) {
  const kind = ((msg as { origin?: { kind?: unknown } }).origin)?.kind;
  return typeof kind === "string" && kind !== "human";
}

/** A short line for a message the user didn't type. Task notifications are XML, eg.
    <task-notification><status>completed</status><summary>Background command "x" completed</summary>...</task-notification> */
export function renderNotice(text: string) {
  const summary = /<summary>([\s\S]*?)<\/summary>/.exec(text)?.[1]?.trim();
  if (/^\s*<task-notification>/.test(text) && summary)
    return `<span class="tool__name">Background task</span> ${escapeHTML(summary)}`;
  const short = text.trim().length > 300 ? text.trim().slice(0, 300) + "…" : text.trim();
  return renderUserText(short);
}

/** A message from another conversation that went along with the user's message: folded, with where it comes from.
    Its link leads to that conversation */
export function renderConversationMessage(part: Extract<MessagePart, { kind: "message" }>, folders: readonly string[] = []) {
  const from = part.link ? `<a href="${escapeHTML(part.link)}">${escapeHTML(part.from || part.convId)}</a>` : escapeHTML(part.from || part.convId);
  const workspace = part.workspace ? ` <span class="chat-message__workspace">(${escapeHTML(part.workspace)})</span>` : "";
  const edited = part.edited ? ` <span class="chat-message__edited">· edited by you</span>` : "";
  return `<details class="chat-message"><summary><span class="tool__name">Message from</span> ${from}${workspace}${edited}</summary>`
    + `<div class="chat-message__text">${renderMarkdown(part.text, folders)}</div></details>`;
}

/** The note that told Claude what became of the messages its conversation sent to others */
function renderSentMessageNote(text: string) {
  const lines = text.split("\n").filter(line => line.startsWith("- "));
  return `<details><summary><span class="tool__name">Hooivork</span> told Claude what became of ${lines.length === 1 ? "a message" : `${lines.length} messages`} it sent to other conversations</summary>`
    + `${lines.map(line => `<div>${escapeHTML(line.slice(2))}</div>`).join("")}</details>`;
}

/** The note that told Claude what the user did with steps it left for them (see leftforuser.ts) */
function renderLeftNote(text: string) {
  const lines = text.split("\n").filter(line => line.startsWith("- "));
  return `<details><summary><span class="tool__name">Hooivork</span> told Claude what you did with ${lines.length === 1 ? "a step" : `${lines.length} steps`} left for you</summary>`
    + `${lines.map(line => `<div>${escapeHTML(line.slice(2).replace(/^\[[0-9a-f]+\] /, ""))}</div>`).join("")}</details>`;
}

/** The items of a text the user sent (`messageId`: its transcript entry, to fork from): their own text, and the
    messages from other conversations and the notes (about sent messages, and about the steps left for the user) that
    Hooivork added to it (see inbox.ts) */
export function userTextItems(text: string, key: string, messageId: string | undefined, folders: readonly string[] = []): ChatItem[] {
  const parts = parseConversationMessages(text);
  if (!parts)
    return [{ key, role: "user", html: renderUserText(text), ...messageId && { messageId } }];
  let ownText = false;
  return parts.map((part, idx): ChatItem => {
    const partKey = `${key}-${idx}`;
    if (part.kind === "message")
      return { key: partKey, role: "message", html: renderConversationMessage(part, folders) };
    if (part.kind === "note")
      return { key: partKey, role: "notice", html: renderSentMessageNote(part.text) };
    if (part.kind === "left-note")
      return { key: partKey, role: "notice", html: renderLeftNote(part.text) };
    const first = !ownText;
    ownText = true;
    return { key: partKey, role: "user", html: renderUserText(part.text), ...first && messageId && { messageId } };
  });
}

/** "$0.0123" under a dollar, "$1.23" from a dollar on, with a "+" when the prices of some models aren't known */
function formatCost(usage: StoredUsage) {
  return `$${usage.costUsd.toFixed(usage.costUsd < 1 ? 4 : 2)}${usage.unpricedModels?.length ? "+" : ""}`;
}

/** "950", "9.4k", "412k", "1.20M": as the context meter shows tokens */
function formatTokens(tokens: number) {
  if (tokens < 1000)
    return String(tokens);
  if (tokens < 1_000_000)
    return `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
  return `${(tokens / 1_000_000).toFixed(2)}M`;
}

/** What is known of a step of /resume-after-summary, besides the summary */
export interface SummaryStep {
  /** What was recorded of it. Without it (eg. in a fork of the conversation) the step has no usage */
  resume?: SummaryResume;
  /** The tokens in Claude's context just before the summary: at the end of the session that was summarized */
  contextBefore?: number;
  /** And just after it: at the end of the first turn of the new session (the summary and Claude's recap). Not known
      while that turn runs */
  contextAfter?: number;
}

/** The tokens in the context at the end of a session's transcript, undefined before its first response */
export function getContextTokens(messages: readonly TranscriptMessage[]) {
  return getContextStats(messages)?.contextTokens;
}

/** The tokens in the context at the end of the first turn of a session: before the second message that isn't a tool
    result */
function getFirstTurnContextTokens(messages: readonly TranscriptMessage[]) {
  let turns = 0;
  const end = messages.findIndex(msg => {
    if (msg.type !== "user" || msg.parent_tool_use_id)
      return false;
    const content = (msg.message as { content?: string | ContentBlock[] } | undefined)?.content;
    const starts = typeof content === "string" ? Boolean(content.trim()) : (content ?? []).some(block => block.type === "text" || block.type === "image");
    return starts && ++turns > 1;
  });
  return getContextTokens(end < 0 ? messages : messages.slice(0, end));
}

/** The message a session starts with after /resume-after-summary (see summaryresume.ts), as one step: a line with
    how much the context shrank, and when you open it what the conversation had used before, what the summary used,
    and the summary itself */
export function renderSummaryStep(summary: string, { resume, contextBefore, contextAfter }: SummaryStep = {}, folders: readonly string[] = []) {
  const context = contextBefore === undefined ? ""
    : ` <span class="chat-summary__context">context ${formatTokens(contextBefore)} → ${contextAfter === undefined ? "…" : formatTokens(contextAfter)} tokens</span>`;
  const row = (label: string, usage: StoredUsage) => `<tr><th>${escapeHTML(label)}</th>`
    + [usage.responses, usage.input, usage.cacheRead, usage.cacheWrite, usage.output].map(count => `<td>${count.toLocaleString("en-US")}</td>`).join("")
    + `<td>${formatCost(usage)}</td></tr>`;
  const unpriced = resume?.before.unpricedModels ?? [];
  return `<details class="chat-summary"><summary><span class="tool__name">Resumed after a summary</span>`
    + context
    + `</summary>`
    + (resume
      ? `<table class="chat-summary__usage"><thead><tr><th></th><th>Responses</th><th>Input</th><th>Cache read</th><th>Cache write</th><th>Output</th><th>Cost</th></tr></thead><tbody>`
        + row("Conversation before the summary", resume.before)
        + row(`Summary (${resume.model})`, resume.summary)
        + `</tbody></table>`
        + `<p class="chat-summary__note">Tokens and cost of the conversation up to the summary (estimated at API prices${unpriced.length ? `, without ${escapeHTML(unpriced.join(", "))}: prices unknown` : ""}), and of writing the summary. `
+ `From here on Claude only knows the summary below, not the messages above it, and the $ of the turns starts again. `
        + `Summarized on ${escapeHTML(new Date(resume.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }))}; `
        + `the conversation above is Claude session <code>${escapeHTML(resume.sessionId)}</code>.</p>`
      : "")
    + `<div class="chat-summary__text">${renderMarkdown(summary, folders)}</div></details>`;
}

/** The message Claude goes on with after Claude Code compacted the conversation (see compaction.ts), as one step like
    that of /resume-after-summary */
export function renderCompactionStep(text: string, { trigger, preTokens, postTokens }: Compaction, folders: readonly string[] = []) {
  const context = preTokens === undefined || postTokens === undefined ? ""
    : ` <span class="chat-summary__context">context ${formatTokens(preTokens)} → ${formatTokens(postTokens)} tokens</span>`;
  const why = trigger === "auto" ? "Claude Code compacted the conversation by itself, as its context was nearly full. " : "";
  return `<details class="chat-summary"><summary><span class="tool__name">Compacted by Claude Code</span>${context}</summary>`
    + `<p class="chat-summary__note">${why}From here on Claude only knows the summary below and the last few messages above it.</p>`
    + `<div class="chat-summary__text">${renderMarkdown(getCompactionSummary(text), folders)}</div></details>`;
}

/** `pending`: ids of tool calls that wait for the user. Their questions aren't shown, as the chat shows them as a form.
    `folders`: the conversation's work folders, for links to files in them (see renderMarkdown).
    `step`: what is known of the summary the session started from, if any (see sessionsToChatItems) */
export async function getChatItems(sessionId: string, cwd: string, pending: ReadonlySet<string> = new Set, folders: readonly string[] = [cwd], step?: SummaryStep, configDir?: string): Promise<ChatItem[]> {
  const [messages, subagents] = await Promise.all([readWholeTranscript(sessionId, cwd, configDir), readSubagentTranscripts(sessionId, cwd, configDir)]);
  return messagesToChatItems(messages, pending, folders, step, getSubagents(subagents, false));
}

/** The chat items of a whole conversation, from the transcripts of its sessions (oldest first, see
    getConversationSessions): of the sessions that were summarized (/resume-after-summary), then of its current one,
    each starting with the step of the summary it started from. Each session's `subagents` are its subagent
    transcripts (see readSubagentTranscripts). `active`: whether Claude Code runs for the conversation, so its current session's subagents can still be working.
    Call loadModels() first, for the context in the steps */
export function sessionsToChatItems(sessions: ReadonlyArray<ConversationSession & { messages: readonly TranscriptMessage[]; subagents?: ReadonlyArray<readonly TranscriptMessage[]> }>, pending: ReadonlySet<string> = new Set, folders: readonly string[] = [], active = false): ChatItem[] {
  return sessions.flatMap((session, idx) => {
    const step: SummaryStep | undefined = session.resume && {
      resume: session.resume,
      contextBefore: getContextTokens(sessions[idx - 1].messages),
      contextAfter: getFirstTurnContextTokens(session.messages)
    };
    return messagesToChatItems(session.messages, session.current ? pending : new Set, folders, step, getSubagents(session.subagents ?? [], active && session.current));
  });
}

/** The chat items of a whole conversation, read from its transcripts. See sessionsToChatItems */
export async function getConversationChatItems(conv: { sessionId: string; cwd: string; claudeConfigDir?: string; summaryResumes?: SummaryResume[] }, pending: ReadonlySet<string> = new Set, folders: readonly string[] = [conv.cwd]): Promise<ChatItem[]> {
  await loadModels();
  const sessions = await Promise.all(getConversationSessions(conv).map(async session => ({
    ...session,
    messages: await readWholeTranscript(session.sessionId, conv.cwd, conv.claudeConfigDir),
    subagents: await readSubagentTranscripts(session.sessionId, conv.cwd, conv.claudeConfigDir)
  })));
  return sessionsToChatItems(sessions, pending, folders);
}

/** The messages of a session that are in Claude's context: since the last compaction, if any (see
    readWholeTranscript). None if there is no session (or transcript) yet. `configDir`: the
    configuration folder of the conversation's account (Conversation.claudeConfigDir), undefined for the default one */
export async function readTranscript(sessionId: string, cwd: string, configDir?: string): Promise<Array<TranscriptMessage & { timestamp?: string }>> {
  if (!sessionId)
    return [];
  try {
    const [messages, patches] = await Promise.all([getSessionMessages(sessionId, { dir: cwd }, configDir), readEditPatches(sessionId, cwd, configDir)]);
    return patches.size ? messages.map(msg => patches.has(msg.uuid) ? { ...msg, editPatches: patches.get(msg.uuid) } : msg) : messages;
  } catch {
    return []; //transcript not written yet
  }
}

/** All messages of a session's transcript, also those from before Claude Code compacted it. The message with the
    summary of a compaction has `compaction`. `configDir`: see readTranscript */
export async function readWholeTranscript(sessionId: string, cwd: string, configDir?: string): Promise<Array<TranscriptMessage & { timestamp?: string }>> {
  if (!sessionId)
    return [];
  const current = await readTranscript(sessionId, cwd, configDir);
  try {
    const { parts, compactions } = await readCompactedHistory(sessionId, cwd, configDir);
    if (!parts.length)
      return current;
    const patches = await readEditPatches(sessionId, cwd, configDir);
    const earlier = parts.map(part => part.map(msg => patches.has(msg.uuid) ? { ...msg, editPatches: patches.get(msg.uuid) } : msg));
    return joinHistory<TranscriptMessage>([...earlier, current], compactions);
  } catch (e) {
    console.error(`Cannot read what was compacted in session ${sessionId}:`, e);
    return current;
  }
}

/** The messages of each subagent of a session, none if it has none (or no transcript yet), with the patches of their
    edit calls (see readTranscript). `configDir`: see readTranscript */
export async function readSubagentTranscripts(sessionId: string, cwd: string, configDir?: string): Promise<Array<Array<TranscriptMessage & { timestamp?: string }>>> {
  if (!sessionId)
    return [];
  try {
    const agents = await listSubagents(sessionId, { dir: cwd }, configDir);
    return await Promise.all(agents.map(async agentId => {
      const [messages, patches] = await Promise.all([
        getSubagentMessages(sessionId, agentId, { dir: cwd }, configDir).catch(() => []),
        readEditPatches(sessionId, cwd, configDir, agentId)
      ]);
      return patches.size ? messages.map(msg => patches.has(msg.uuid) ? { ...msg, editPatches: patches.get(msg.uuid) } : msg) : messages;
    }));
  } catch {
    return [];
  }
}

/** The subagents of a session for messagesToChatItems, from its subagent transcripts (see readSubagentTranscripts).
    Each transcript belongs to the Agent call its messages name as their parent_tool_use_id */
export function getSubagents(transcripts: ReadonlyArray<readonly TranscriptMessage[]>, active: boolean): Subagents {
  const byCall = new Map<string, readonly TranscriptMessage[]>();
  for (const messages of transcripts) {
    const callId = messages.find(msg => msg.parent_tool_use_id)?.parent_tool_use_id;
    if (callId)
      byCall.set(callId, messages);
  }
  return { byCall, active };
}

/** A message of a transcript, or one the SDK's query() sent: what the chat uses of them */
export interface TranscriptMessage {
  type: string;
  uuid?: string;
  parent_tool_use_id?: string | null;
  message?: unknown;
  /** The patches of the edit calls this message has the results of (see editpatches.ts). Not from the SDK */
  editPatches?: EditPatches;
  /** Set on the message with the summary of a compaction (see readWholeTranscript). Not from the SDK */
  compaction?: Compaction;
}

/** Turn the messages of a transcript (or those a query() sent, eg. a blocker's check) into chat items. See getChatItems */
export function messagesToChatItems(messages: readonly TranscriptMessage[], pending: ReadonlySet<string> = new Set, folders: readonly string[] = [], step?: SummaryStep, subagents: Subagents = noSubagents, parentToolUseId: string | null = null): ChatItem[] {
  const items: ChatItem[] = [];
  const agentCalls = new Map<string, { item: ChatItem; line: string; result?: { text: string; failed: boolean } }>(); //Agent calls with a subagent transcript, by call id
  const imageToolUses = new Set<string>(); //ids of show_image calls
  const pageItems = new Map<string, ChatItem>(); //the page items of show_page calls by call id, removed if the call failed
  const questionItems = new Map<string, ChatItem>(); //AskUserQuestion items by tool call id, to add the answers to
  const toolItems = new Map<string, { item: ChatItem; line: string; diff?: string; stat?: string; replaceAll?: boolean; file?: string }>(); //other tool calls by id, to add their results to
  messages.forEach((msg, msgIdx) => {
    if ((msg.parent_tool_use_id ?? null) !== parentToolUseId) //a subagent's messages are shown below its Agent call
      return;
    const uuid = msg.uuid ?? `m${msgIdx}`;
    const message = msg.message as { content?: string | ContentBlock[] } | undefined;
    const content = typeof message?.content === "string" ? [{ type: "text", text: message.content }] : message?.content ?? [];

    //The images the user sent along with a message, together in one item before its text
    const userImages = msg.type === "user" && !isNotFromUser(msg) ? content.filter(isShowableImage) : [];
    if (userImages.length)
      items.push({ key: `${uuid}-images`, role: "userimage", html: `<figure class="chat-image">${userImages.map(renderImage).join("")}</figure>` });

    content.forEach((block, idx) => {
      const key = `${uuid}-${idx}`;
      if (block.type === "text" && block.text?.trim()) {
        if (msg.type === "user" && isNotFromUser(msg))
          items.push({ key, role: "notice", html: renderNotice(block.text) });
        else if (msg.type === "user" && msg.compaction)
          items.push({ key, role: "summary", html: renderCompactionStep(block.text, msg.compaction, folders) });
        else if (msg.type === "user" && parseResumePrompt(block.text) !== null)
          items.push({ key, role: "summary", html: renderSummaryStep(parseResumePrompt(block.text)!, step, folders) });
        else if (msg.type === "user")
          items.push(...userTextItems(block.text, key, parentToolUseId === null ? uuid : undefined, folders));
        else if (msg.type === "assistant")
          items.push({ key, role: "assistant", html: renderMarkdown(block.text, folders) });
      } else if (block.type === "thinking" && msg.type === "assistant" && block.thinking?.trim()) {
        //Most thinking blocks have only a signature: Claude Code asks for its text only with showThinking
        items.push({ key, role: "thinking", html: renderThinking(block.thinking, folders) });
      } else if (block.type === "tool_use" && msg.type === "assistant" && block.name === askUserQuestionToolName) {
        if (pending.has(block.id ?? ""))
          return;
        const item: ChatItem = { key, role: "question", html: renderQuestions(block.input), ...block.id && { toolUseId: block.id } };
        items.push(item);
        if (block.id)
          questionItems.set(block.id, item);
      } else if (block.type === "tool_use" && msg.type === "assistant" && block.name === openQuestionToolName) {
        //Not shown: what Claude reported is the conversation's status (Has a question), and Claude's reply has the
        //question. Its result has no item to go to, so it isn't shown either
      } else if (block.type === "tool_use" && msg.type === "assistant" && agentToolNames.has(block.name ?? "") && block.id && subagents.byCall.has(block.id)) {
        const line = describeAgentCall(block.name!, block.input);
        const subagentItems = messagesToChatItems(subagents.byCall.get(block.id)!, pending, folders, undefined, subagents, block.id);
        const item: ChatItem = { key, role: "tool", html: line, tool: { name: block.name! }, toolUseId: block.id, subagent: { status: "running", items: subagentItems } };
        items.push(item);
        agentCalls.set(block.id, { item, line });
      } else if (block.type === "tool_use" && msg.type === "assistant") {
        const name = block.name ?? "tool";
        const toolDiff = getToolDiff(name, block.input);
        const line = describeToolUse(name, block.input);
        const stat = toolDiff ? renderDiffStat(toolDiff) : "";
        const diff = toolDiff?.lines.length ? renderToolDiff(toolDiff) : undefined;
        const file = editTools.has(name) && typeof block.input?.file_path === "string" ? block.input.file_path : undefined;
        const item: ChatItem = { key, role: "tool", html: renderToolCall(line + stat, undefined, diff), tool: { name, ...file ? { file } : {} }, ...block.id && { toolUseId: block.id } };
        items.push(item);
        if (block.id)
          toolItems.set(block.id, { item, line, diff, stat, replaceAll: toolDiff?.replaceAll, file });
        if (block.name === showImageToolName && block.id)
          imageToolUses.add(block.id);
        //A page is shown as soon as the call is made: drawn from its input, not its result
        const page = block.name === showPageToolName && block.id ? getPageInfo(block.input, getOwnHosts()) : null;
        if (page) {
          const pageItem: ChatItem = { key: `${uuid}-page${idx}`, role: "page", html: renderPageCard(page), page, toolUseId: block.id };
          items.push(pageItem);
          pageItems.set(block.id!, pageItem);
        }
      } else if (block.type === "tool_result" && msg.type === "user" && questionItems.has(block.tool_use_id ?? "")) {
        //The transcript has the answers only as the text Claude got, eg. 'Your questions have been answered: "..."="..."'
        const text = getResultText(block.content).trim();
        if (text)
          questionItems.get(block.tool_use_id!)!.html += `<p class="chat-question__answer">${renderUserText(text)}</p>`;
      } else if (block.type === "tool_result" && msg.type === "user" && agentCalls.has(block.tool_use_id ?? "")) {
        const call = agentCalls.get(block.tool_use_id!)!;
        call.result = { text: getResultText(block.content), failed: block.is_error === true };
        if (call.result.failed)
          call.item.tool!.failed = true;
      } else if (block.type === "tool_result" && msg.type === "user") {
        const call = toolItems.get(block.tool_use_id ?? "");
        const isImage = imageToolUses.has(block.tool_use_id ?? "");
        if (call) {
          const failed = block.is_error === true;
          if (failed)
            call.item.tool!.failed = true;
          //A show_page call that failed (eg. an address it refused) shows no page
          const pageItem = failed && pageItems.get(block.tool_use_id ?? "");
          if (pageItem)
            items.splice(items.indexOf(pageItem), 1);
          //show_image's result is shown as an image item. Its text is only the caption, shown there too
          //The patch Claude Code stored with an edit's result, with line numbers, replaces the diff from its input
          const hunks = !failed && msg.editPatches?.[block.tool_use_id ?? ""];
          const patchDiff = hunks ? getPatchDiff(hunks, call.replaceAll) : null;
          if (patchDiff) {
            call.stat = renderDiffStat(patchDiff);
            call.diff = renderToolDiff(patchDiff, call.file ? resolveFileRef({ folders }, call.file) : null);
          }
          //A failed edit changed nothing: no "+3 −1", and its error instead of the diff
          call.item.html = renderToolCall(call.line + (failed ? "" : call.stat ?? ""), { text: isImage && !failed ? "" : getResultText(block.content), failed }, call.diff);
        }
        if (isImage) {
          const html = renderImageResult(block.content);
          if (html)
            items.push({ key, role: "image", html });
        }
      }
      //redacted thinking and other image blocks aren't shown
    });
  });
  for (const [callId, call] of agentCalls)
    finishAgentCall(call, subagents.byCall.get(callId)!, subagents.active);
  return items;
}

/** The line of an Agent call, eg. "Agent Explore: Find the chat model code" */
function describeAgentCall(name: string, input: Record<string, unknown> = {}) {
  const type = typeof input.subagent_type === "string" && input.subagent_type ? ` <span class="tool__agent-type">${escapeHTML(input.subagent_type)}</span>` : "";
  const description = typeof input.description === "string" ? input.description : typeof input.prompt === "string" ? input.prompt : "";
  const short = description.length > 200 ? description.slice(0, 200) + "…" : description;
  return `<span class="tool__name">${escapeHTML(name)}</span>${type}${short ? ` <code>${escapeHTML(short)}</code>` : ""}`;
}

/** Whether a subagent's transcript ends with its final answer: a response that didn't stop for tool calls. Claude
    Code writes a response's entries once it is complete, each with the response's stop_reason */
function hasFinished(messages: readonly TranscriptMessage[]) {
  const last = messages.at(-1);
  const stopReason = last?.type === "assistant" ? (last.message as { stop_reason?: unknown } | undefined)?.stop_reason : null;
  return typeof stopReason === "string" && stopReason !== "tool_use";
}

/** Work out the status of an Agent call once all messages are seen, and complete its line. The call's result comes
    when the subagent has finished, or right away when it runs in the background (then only its own transcript tells
    when it is done) */
function finishAgentCall(call: { item: ChatItem; line: string; result?: { text: string; failed: boolean } }, messages: readonly TranscriptMessage[], active: boolean) {
  const subagent = call.item.subagent!;
  if (call.result?.failed)
    subagent.status = "failed";
  else if (hasFinished(messages))
    subagent.status = "done";
  else
    subagent.status = active ? "running" : "stopped";
  if (call.result?.failed && call.result.text.trim())
    subagent.items.push({ key: `${call.item.key}-error`, role: "notice", html: renderToolResult(call.result.text) });
  const calls = subagent.items.filter(item => item.role === "tool").length;
  const status = subagent.status === "failed" ? ` <span class="tool__failed">failed</span>`
    : subagent.status === "done" ? ""
      : ` <span class="tool__status">${subagent.status}</span>`;
  call.item.html = call.line + status + (calls ? ` <span class="tool__count">${calls === 1 ? "1 tool call" : `${calls} tool calls`}</span>` : "");
}

/** The text the user typed in a message, "" if none */
function getUserText(msg: TranscriptMessage) {
  const content = (msg.message as { content?: string | ContentBlock[] } | undefined)?.content;
  if (typeof content === "string")
    return content.trim();
  return (content ?? []).filter(block => block.type === "text" && block.text?.trim()).map(block => block.text!.trim()).join("\n\n");
}

/** Where to fork a conversation to send one of your messages again: the text of the message with id `messageId`, the
    session it is in (`sessionId`: the current one, or one that /resume-after-summary summarized), and the id of the
    transcript entry just before it (`previousId`, null if it is the first message: the fork then starts without
    history). `summaryResumes`: the summaries the conversation went on from before that session, for the fork to have
    the same history. Also a message from before a compaction: the fork then has the context Claude had at that point.
    `inbox`: the messages from other conversations that went along with it. Throws if it isn't a message you typed in
    the conversation */
export async function findForkPoint(conv: { sessionId: string; cwd: string; claudeConfigDir?: string; summaryResumes?: SummaryResume[] }, messageId: string): Promise<{ text: string; inbox: SentConversationMessage[]; sessionId: string; previousId: string | null; summaryResumes: SummaryResume[] }> {
  const sessions = getConversationSessions(conv);
  for (let sessionIdx = sessions.length - 1; sessionIdx >= 0; --sessionIdx) { //most likely a recent message
    const { sessionId } = sessions[sessionIdx];
    const messages = (await readWholeTranscript(sessionId, conv.cwd, conv.claudeConfigDir)).filter(msg => !msg.parent_tool_use_id);
    const idx = messages.findIndex(msg => msg.uuid === messageId);
    if (idx < 0)
      continue;
    const msg = messages[idx];
    //Without what Hooivork added. The notes aren't needed again, the messages from other conversations are
    const { text, messages: inbox } = splitAddedBlocks(getUserText(msg));
    if (msg.type !== "user" || msg.compaction || isNotFromUser(msg) || parseResumePrompt(text) !== null)
      break;
    if (!text && !inbox.length)
      throw new Error("This message has no text to send again");
    return { text, inbox, sessionId, previousId: messages[idx - 1]?.uuid ?? null, summaryResumes: getAppliedResumes(conv).slice(0, sessionIdx) };
  }
  throw new Error("This message can't be forked from: it isn't one you sent in this conversation");
}
