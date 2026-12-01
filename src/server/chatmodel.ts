/* Converts a Claude session transcript into chat items for the chat pane */

import { getSessionMessages, type SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import MarkdownIt from "markdown-it";
import { imageTypes } from "./imagetool.ts";
import { showImageToolName } from "./tools.ts";

export interface ChatItem {
  key: string;
  /** "image": images Claude showed (show_image), "userimage": images the user sent along with a message */
  role: "user" | "userimage" | "assistant" | "tool" | "image" | "question" | "notice";
  /** Rendered HTML. Safe to insert: markdown is rendered with raw HTML disabled, other text is escaped */
  html: string;
  /** For a message the user typed (role "user"): the id of its transcript entry, to fork the conversation from (see
      findForkPoint) */
  messageId?: string;
}

/** Claude's built-in tool for asking the user questions (see toolrequests.ts) */
export const askUserQuestionToolName = "AskUserQuestion";

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: false });

export function renderMarkdown(text: string) {
  return markdown.render(text);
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

/** One line describing a tool call, eg "Bash: npm test" */
function describeToolUse(name: string, input: Record<string, unknown> = {}) {
  const detail = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query ?? input.description ?? input.prompt;
  const text = typeof detail === "string" ? detail : Object.keys(input).length ? JSON.stringify(input) : "";
  const short = text.length > 200 ? text.slice(0, 200) + "…" : text;
  return `<span class="tool__name">${escapeHTML(name)}</span>${short ? ` <code>${escapeHTML(short)}</code>` : ""}`;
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
function isNotFromUser(msg: object) {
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

/** `pending`: ids of tool calls that wait for the user. Their questions aren't shown, as the chat shows them as a form */
export async function getChatItems(sessionId: string, cwd: string, pending: ReadonlySet<string> = new Set): Promise<ChatItem[]> {
  if (!sessionId)
    return [];

  let messages;
  try {
    messages = await getSessionMessages(sessionId, { dir: cwd });
  } catch {
    return []; //transcript not written yet
  }

  const items: ChatItem[] = [];
  const imageToolUses = new Set<string>(); //ids of show_image calls
  const questionItems = new Map<string, ChatItem>(); //AskUserQuestion items by tool call id, to add the answers to
  for (const msg of messages) {
    if (msg.parent_tool_use_id) //skip subagent internals
      continue;
    const message = msg.message as { content?: string | ContentBlock[] } | undefined;
    const content = typeof message?.content === "string" ? [{ type: "text", text: message.content }] : message?.content ?? [];

    //The images the user sent along with a message, together in one item before its text
    const userImages = msg.type === "user" && !isNotFromUser(msg) ? content.filter(isShowableImage) : [];
    if (userImages.length)
      items.push({ key: `${msg.uuid}-images`, role: "userimage", html: `<figure class="chat-image">${userImages.map(renderImage).join("")}</figure>` });

    content.forEach((block, idx) => {
      const key = `${msg.uuid}-${idx}`;
      if (block.type === "text" && block.text?.trim()) {
        if (msg.type === "user" && isNotFromUser(msg))
          items.push({ key, role: "notice", html: renderNotice(block.text) });
        else if (msg.type === "user")
          items.push({ key, role: "user", html: renderUserText(block.text), messageId: msg.uuid });
        else if (msg.type === "assistant")
          items.push({ key, role: "assistant", html: renderMarkdown(block.text) });
      } else if (block.type === "tool_use" && msg.type === "assistant" && block.name === askUserQuestionToolName) {
        if (pending.has(block.id ?? ""))
          return;
        const item: ChatItem = { key, role: "question", html: renderQuestions(block.input) };
        items.push(item);
        if (block.id)
          questionItems.set(block.id, item);
      } else if (block.type === "tool_use" && msg.type === "assistant") {
        items.push({ key, role: "tool", html: describeToolUse(block.name ?? "tool", block.input) });
        if (block.name === showImageToolName && block.id)
          imageToolUses.add(block.id);
      } else if (block.type === "tool_result" && msg.type === "user" && questionItems.has(block.tool_use_id ?? "")) {
        //The transcript has the answers only as the text Claude got, eg. 'Your questions have been answered: "..."="..."'
        const text = getResultText(block.content).trim();
        if (text)
          questionItems.get(block.tool_use_id!)!.html += `<p class="chat-question__answer">${renderUserText(text)}</p>`;
      } else if (block.type === "tool_result" && msg.type === "user" && imageToolUses.has(block.tool_use_id ?? "")) {
        const html = renderImageResult(block.content);
        if (html)
          items.push({ key, role: "image", html });
      }
      //other tool results, thinking and other image blocks aren't shown
    });
  }
  return items;
}

/** The text the user typed in a message, "" if none */
function getUserText(msg: SessionMessage) {
  const content = (msg.message as { content?: string | ContentBlock[] } | undefined)?.content;
  if (typeof content === "string")
    return content.trim();
  return (content ?? []).filter(block => block.type === "text" && block.text?.trim()).map(block => block.text!.trim()).join("\n\n");
}

/** Where to fork a conversation to send one of your messages again: the text of the message with id `messageId`,
    and the id of the transcript entry just before it (`previousId`, null if it is the first message: the fork then
    starts without history). Throws if it isn't a message you typed in the session's current history */
export async function findForkPoint(sessionId: string, cwd: string, messageId: string): Promise<{ text: string; previousId: string | null }> {
  const messages = (await getSessionMessages(sessionId, { dir: cwd })).filter(msg => !msg.parent_tool_use_id);
  const idx = messages.findIndex(msg => msg.uuid === messageId);
  const msg = messages[idx];
  if (!msg || msg.type !== "user" || isNotFromUser(msg))
    throw new Error("This message can't be forked from: it isn't one you sent in this conversation");
  const text = getUserText(msg);
  if (!text)
    throw new Error("This message has no text to send again");
  return { text, previousId: idx > 0 ? messages[idx - 1].uuid : null };
}
