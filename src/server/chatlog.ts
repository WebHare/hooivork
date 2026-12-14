/* Keeps a readable log of every Claude conversation in its workspace's folder:
   ~/.hooivork/workspaces/<workspace id>/conversations/<conversation id>.html

   It is one self-contained HTML file (styles inline, no scripts, nothing loaded from elsewhere), so it can be opened,
   mailed or archived by itself. It is written again from Claude's transcript after every turn. The transcript in
   ~/.claude/projects stays the source: the log is only for reading. */

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { groupToolCalls, isToolGroup, type ToolGroup } from "../shared/toolgroups.ts";
import { escapeHTML, getConversationChatItems, type ChatItem } from "./chatmodel.ts";
import { getConversationLogPath, getWorkspaceDir } from "./config.ts";
import { getConversationFolders } from "./filelinks.ts";
import { readSettings } from "./settings.ts";
import { readState, type Conversation, type Workspace } from "./state.ts";

const style = `
body { margin: 0; padding: 24px 16px; background: #f7f7f8; color: #1f1f1f; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
main { display: flex; flex-direction: column; gap: 10px; max-width: 900px; margin: 0 auto; }
header { margin-bottom: 10px; }
h1 { margin: 0 0 6px; font-size: 20px; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 0; color: #666; font-size: 12px; }
dt { font-weight: 600; }
dd { margin: 0; overflow-wrap: anywhere; }
.item { border-radius: 12px; overflow-wrap: anywhere; }
.item > :first-child { margin-top: 0; }
.item > :last-child { margin-bottom: 0; }
.user { align-self: flex-end; max-width: 80%; background: #dbe9ff; padding: 8px 14px; }
.assistant { background: #fff; padding: 10px 16px; box-shadow: 0 1px 2px rgb(0 0 0 / 8%); }
.message { align-self: flex-end; max-width: 80%; background: #fff6dc; padding: 6px 14px; border: 1px solid #ecd9a0; }
.chat-message > summary { cursor: pointer; font-size: 12px; color: #666; }
.notice { align-self: center; padding: 2px 10px; font-size: 12px; font-style: italic; color: #666; }
.tool { align-self: flex-start; padding: 2px 10px; font-size: 12px; color: #666; border-left: 3px solid #d0d0d0; border-radius: 0; }
.tool__name { font-weight: 600; }
.tool__call > summary, .toolgroup > summary { cursor: pointer; }
.tool__result { margin: 4px 0 0; max-height: 320px; overflow: auto; white-space: pre-wrap; font-size: 11.5px; color: #333; }
.tool__more { font-style: italic; }
.tool__failed { color: #b00020; font-weight: 600; }
.tool__added { color: #1a7f37; }
.tool__removed { color: #b00020; }
.tool__diff { margin: 4px 0 0; max-height: 320px; overflow: auto; font: 11.5px/1.45 ui-monospace, Menlo, monospace; color: #333; background: #fbfbfc; }
.tool__diffline { padding: 0 8px; white-space: pre; }
.tool__diffline--add { background: #e6f7ea; }
.tool__diffline--del { background: #fdeaea; }
.tool__diffline--sep, .tool__diffnote { padding: 0 8px; color: #666; }
.tool__diffno { display: inline-block; min-width: 3.5ch; margin-right: 8px; text-align: right; color: #999; user-select: none; }
.tool__diffno a { color: inherit; text-decoration: none; }
.toolgroup { align-self: flex-start; max-width: 100%; padding: 2px 10px; font-size: 12px; color: #666; border-left: 3px solid #d0d0d0; border-radius: 0; }
.toolgroup > summary { font-weight: 600; }
.toolgroup__items { display: flex; flex-direction: column; gap: 4px; margin: 4px 0 2px; }
.toolgroup__items .tool { border-left: none; padding: 0 0 0 12px; }
.image { align-self: flex-start; max-width: 100%; }
.userimage { align-self: flex-end; max-width: 80%; }
.userimage .chat-image { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.userimage .chat-image img { max-height: 240px; }
.userimage .chat-image img + img { margin-top: 0; }
.question { align-self: flex-start; max-width: 80%; background: #fff7e8; border: 1px solid #f0d9b5; padding: 8px 14px; }
.chat-question p { margin: 0 0 4px; }
.chat-question__header { font-size: 11px; font-weight: 600; text-transform: uppercase; color: #8a5a00; }
.chat-question__answer { margin: 6px 0 0; color: #555; font-size: 13px; }
.thinking { align-self: stretch; contain: inline-size; padding: 2px 10px; font-size: 12px; color: #666; border-left: 3px dotted #d0d0d0; border-radius: 0; }
.chat-thinking > summary { cursor: pointer; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.chat-thinking__label { font-weight: 600; }
.chat-thinking__preview { font-style: italic; }
.chat-thinking[open] .chat-thinking__preview { display: none; }
.chat-thinking__text { margin-top: 4px; font-style: italic; color: #444; }
.chat-thinking__text > :first-child { margin-top: 0; }
.chat-thinking__text > :last-child { margin-bottom: 0; }
.toolgroup__items .thinking { border-left: none; padding: 0 0 0 12px; }
.toolgroup:has(> .toolgroup__items > .thinking) { align-self: stretch; }
.subagent > summary { cursor: pointer; }
.tool__agent-type, .tool__status, .tool__count { color: #888; }
.tool__count::before, .tool__status::before { content: "· "; }
.subagent__items { display: flex; flex-direction: column; gap: 6px; margin: 6px 0 2px; color: #1f1f1f; font-size: 14px; }
.subagent__items .user { align-self: stretch; max-width: none; background: #eef1f5; font-size: 13px; }
.subagent__items .user::before { content: "Prompt"; display: block; font-size: 11px; font-weight: 600; text-transform: uppercase; color: #666; }
.subagent:has(> .subagent__items) { align-self: stretch; }
.summary { align-self: stretch; padding: 2px 10px; font-size: 12px; color: #666; border-left: 3px solid #d0d0d0; border-radius: 0; }
.chat-summary > summary { cursor: pointer; }
.chat-summary__usage { display: block; max-width: 100%; margin: 6px 0; overflow-x: auto; white-space: nowrap; }
.chat-summary__usage th { text-align: left; }
.chat-summary__usage td { text-align: right; }
.chat-summary__text { margin-top: 6px; padding: 8px 14px; background: #fff; border-radius: 8px; color: #1f1f1f; font-size: 13px; }
.chat-summary__text h1, .chat-summary__text h2, .chat-summary__text h3 { margin: 12px 0 4px; font-size: 1.1em; }
.chat-image { margin: 0; }
.chat-image img { display: block; max-width: 100%; border-radius: 8px; box-shadow: 0 1px 2px rgb(0 0 0 / 8%); }
.chat-image img + img { margin-top: 8px; }
.chat-image figcaption { margin-top: 4px; font-size: 12px; color: #666; }
.chat-page-card { padding: 8px 10px; border: 1px solid #ddd; border-radius: 8px; }
.chat-page-card__origin { font-size: 12px; color: #666; }
pre { background: #f2f2f2; border-radius: 6px; padding: 8px 10px; overflow-x: auto; font-size: 12.5px; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.92em; background: #f2f2f2; border-radius: 4px; padding: 1px 4px; }
pre code, .tool code { background: none; padding: 0; }
table { border-collapse: collapse; }
th, td { border: 1px solid #ddd; padding: 4px 8px; }
@media print { body { background: #fff; } .assistant { box-shadow: none; border: 1px solid #ddd; } }
`;

interface LogOptions {
  collapseToolCalls: boolean;
  showThinking: boolean;
}

/** An item. An Agent call with what its subagent did is a line you can expand to the subagent's items, like in the chat */
function renderItem(item: ChatItem, options: LogOptions): string {
  if (item.subagent)
    return `<details class="item tool subagent"><summary>${item.html}</summary>`
      + `<div class="subagent__items">${renderEntries(item.subagent.items, options)}</div></details>`;
  return `<div class="item ${item.role}">${item.html}</div>`;
}

/** A run of tool calls as one line you can expand, like in the chat */
function renderGroup(group: ToolGroup<ChatItem>, options: LogOptions) {
  const failed = group.failed ? `<span class="tool__failed"> · ${group.failed} failed</span>` : "";
  return `<details class="item toolgroup"><summary>${escapeHTML(group.summary)}${failed}</summary>`
    + `<div class="toolgroup__items">${group.items.map(item => renderItem(item, options)).join("\n")}</div></details>`;
}

/** Items (the chat's, or a subagent's) with their runs of tool calls grouped, and without thinking unless it's shown */
function renderEntries(items: readonly ChatItem[], options: LogOptions) {
  const shown = options.showThinking ? items : items.filter(item => item.role !== "thinking");
  return (options.collapseToolCalls ? groupToolCalls(shown) : shown).map(entry => isToolGroup(entry) ? renderGroup(entry, options) : renderItem(entry, options)).join("\n");
}

/** The log as an HTML document. Item HTML is already safe to insert (see chatmodel.ts), everything else is escaped
    here. With `collapseToolCalls`, runs of tool calls are grouped as in the chat. Claude's thinking is only in it
    with `showThinking` */
export function renderChatLog(workspace: Pick<Workspace, "title">, conv: Conversation, items: ChatItem[], generated: Date, { collapseToolCalls = true, showThinking = false } = {}): string {
  const facts: Array<[string, string]> = [
    ["Workspace", workspace.title],
    ["Started", new Date(conv.started).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })],
    ["Working folder", conv.cwd],
    ["Model", conv.model ?? ""],
    ["Permission mode", conv.permissionMode ?? ""],
    ["Claude session", conv.sessionId],
    ["Log written", generated.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })]
  ];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHTML(conv.name)}</title>
<style>${style}</style>
</head>
<body>
<main>
<header>
<h1>${escapeHTML(conv.name)}</h1>
<dl>
${facts.filter(([, value]) => value).map(([label, value]) => `<dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd>`).join("\n")}
</dl>
</header>
${renderEntries(items, { collapseToolCalls, showThinking })}
</main>
</body>
</html>
`;
}

/** Write the log of a conversation again from its transcript. Returns the path, or null if there is nothing to log
    (or the conversation was removed) */
export async function writeChatLog(workspaceId: string, convId: string): Promise<string | null> {
  const state = await readState();
  const workspace = state.workspaces.find(t => t.id === workspaceId);
  const conv = workspace?.conversations.find(c => c.id === convId);
  if (!workspace || !conv)
    return null;
  const items = await getConversationChatItems(conv, new Set, await getConversationFolders(workspace, conv));
  if (!items.length)
    return null; //no transcript (yet). Don't replace an earlier log by an empty one

  const file = getConversationLogPath(workspaceId, convId);
  await mkdir(path.dirname(file), { recursive: true });
  const { collapseToolCalls, showThinking } = await readSettings();
  await writeFile(file + ".tmp", renderChatLog(workspace, conv, items, new Date, { collapseToolCalls, showThinking }));
  await rename(file + ".tmp", file);

  /* The workspace or conversation may have been removed while we were writing. deleteWorkspace and removeConversation update
     the state before they delete files, so either they delete our log, or we see here that it's gone */
  const after = (await readState()).workspaces.find(t => t.id === workspaceId);
  if (!after) {
    await rm(getWorkspaceDir(workspaceId), { recursive: true, force: true });
    return null;
  }
  if (!after.conversations.some(c => c.id === convId)) {
    await rm(file, { force: true });
    return null;
  }
  return file;
}

export async function removeChatLog(workspaceId: string, convId: string) {
  await rm(getConversationLogPath(workspaceId, convId), { force: true });
}

/** The file name to download a conversation's log as: its name, without what file systems don't take, ending in
    .html. The conversation id when nothing is left of the name */
export function getChatLogFileName(name: string, convId: string) {
  const base = name
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "") //no hidden file
    .slice(0, 100)
    .trim();
  return `${base || convId}.html`;
}

export interface ChatLogDownload {
  fileName: string;
  html: Buffer;
}

/** The log of a conversation to download (see "The log in the workspace's folder" in doc/conversations.md). null if the
    conversation isn't in that workspace, or has no log yet (no turn has ended). Throws on invalid ids */
export async function getChatLogDownload(workspaceId: string, convId: string): Promise<ChatLogDownload | null> {
  const file = getConversationLogPath(workspaceId, convId); //checks the ids
  const conv = (await readState()).workspaces.find(t => t.id === workspaceId)?.conversations.find(c => c.id === convId);
  if (!conv)
    return null;
  try {
    return { fileName: getChatLogFileName(conv.name, convId), html: await readFile(file) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      return null;
    throw e;
  }
}
