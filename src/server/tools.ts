/* Hooivork's own tools for Claude, as an in-process MCP server named "hooivork", created for each Claude Code process:
   - show_image puts an image file in the chat (imagetool.ts)
   - add_todo and list_todos work on the task's todo list, the user's todos and reminders (todos.ts)
   - list_workspaces lists all workspaces, list_conversations finds conversations (with a link to each, see
     shared/links.ts), draft_new_conversation adds a draft with a prompt to a workspace (a "Draft #<n>" row)
     for the user to send (or not): Claude can't start a conversation itself (drafts.ts)
   - archive_this_conversation archives the conversation when the turn ends, if the user asked for it
     (ConversationRunner.requestArchive)
   The instructions tell Claude what they are for. All of them are allowed without asking (see allowedTools) and
   always loaded, not deferred behind ToolSearch, so Claude knows it has them. */

import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { showImageTool } from "./imagetool.ts";
import { addNewConversationDraft, countNewConversationDrafts, maxDraftFileBytes, maxDraftFiles, maxDraftFilesBytes } from "./drafts.ts";
import { getBaseUrl } from "./config.ts";
import { describeWorkFolder, readState, type Conversation, type Task } from "./state.ts";
import { conversationIdOfDraft, conversationUrl } from "../shared/links.ts";
import { addTodo, listTodos } from "./todos.ts";

export const toolServerName = "hooivork";
export const showImageToolName = `mcp__${toolServerName}__show_image`;

/** The tools that never need permission: they only read a file or the list of workspaces, or only change the task's
    todo list, the lists of workspaces and conversations, add a draft for a new conversation or archive the conversation, which the user sees and can undo right away */
export const allowedTools = new Set(["show_image", "add_todo", "list_todos", "list_workspaces", "list_conversations", "draft_new_conversation", "archive_this_conversation"].map(name => `mcp__${toolServerName}__${name}`));

export const toolInstructions = `This conversation runs in Hooivork, which shows it as a chat that belongs to a workspace (a piece of work with its own folders, conversations and todo list).

When you refer to a file (or a line in it), write a Markdown link with its path relative to the working folder, and the line as #L<number>, eg. [siterequest.ts:269](whtree/jssdk/router/src/siterequest.ts#L269) or [the config](etc/config.yml). The user can click it to see the file, its changes or open it in their editor. Use an absolute path for files in the workspace's other folders. Don't link files outside the workspace's folders.

The chat can show images. To show the user an image file (a screenshot, a chart, a generated picture), call show_image instead of writing a Markdown image link, which the chat can't display.

The workspace has a todo list, shown next to this conversation: the user's own todos and reminders for the workspace. Use add_todo:
- when the user asks you to remind them of something, or to put something on their todo list;
- on your own, for each step the user has to do themselves and must not forget. Typical ones from coding work: create or store a secret or token (eg. in a password manager), replace placeholder values in a config file, rotate a credential that leaked, run a command on a server, check something on the first deploy, follow up with someone, make a decision only they can make.

Before you end your turn, reread your reply. If it tells the user to do something themselves, call add_todo for each such step in that same turn, and say in your reply that you added it. Don't ask first, and don't only mention the step.

Don't put your own work steps there, track those with your own todo tool. Use list_todos when the user asks what is on their list or what they still have to do for the workspace.

Hooivork has other workspaces too. list_workspaces lists them all.

To find a conversation (eg. "my earlier conversation about X"), call list_conversations with a query: it searches the names and first prompts of the conversations, in all workspaces or one. A Claude session id (eg. the name of a transcript file in ~/.claude/projects that you found with grep) also finds its conversation. Each conversation and workspace comes with a link that opens it in Hooivork, and draft_new_conversation gives the link of the draft it adds (which becomes the conversation's when the user sends it), so you can link it right away. When you refer to a conversation or workspace, write a Markdown link with exactly that link, eg. [the conversation about the login page](http://127.0.0.1:7775/#!/workspace/<id>/conversation/<id>): never build such a link yourself. To hand work to a new conversation in a workspace (this one or another), call draft_new_conversation with its prompt: that doesn't start the conversation, it puts the prompt in a draft the user sees in the workspace's conversation list, and the user decides whether to send it. Write the prompt so it stands on its own: the new conversation doesn't see this one.

To hand files to that conversation (eg. a mockup, a screenshot or notes that aren't part of the workspace's folders), pass their absolute paths in draft_new_conversation's attachments: Hooivork copies them into the draft, shows them to the user, and gives the new conversation their paths when the draft is sent. Never put files of your own anywhere in Hooivork's data folder (~/.hooivork, or $HOOIVORK_HOME): it belongs to Hooivork. Make files you hand over in the workspace's folders or a temporary folder, and attach them.

When the user explicitly asks you to archive this conversation, call archive_this_conversation. Never archive on your own initiative.`;

/** The todo tools, for the task the conversation belongs to */
export function todoTools(taskId: string) {
  return {
    addTodo: tool("add_todo",
      "Add an item to the user's todo list of this workspace, which they see next to this conversation in Hooivork. Use it when the user asks you to remind them of something or to add something to their list. Also use it on your own, before ending your turn, for every step your reply leaves for the user to do: eg. store a secret in 1Password, fill in placeholder config values, rotate a leaked credential, run a command on a server, verify something after a deploy. Tell them you added it. Not for your own work steps. Items have no due date or time: if when matters, say it in the title.",
      {
        title: z.string().describe("Short and actionable, eg. \"Ask Jan to review the migration\" or \"Before the release: update the changelog\"")
      },
      async ({ title }) => {
        try {
          await addTodo(taskId, title);
          return { content: [{ type: "text", text: `Added to the todo list: ${title.trim()}` }] };
        } catch (e) {
          return { content: [{ type: "text", text: (e as Error).message }], isError: true };
        }
      },
      { alwaysLoad: true }),
    listTodos: tool("list_todos",
      "List the user's todo list of this workspace: the items still to do, and with include_completed also the completed ones.",
      {
        include_completed: z.boolean().optional().describe("Also list the completed items")
      },
      async ({ include_completed }) => {
        try {
          const items = (await listTodos(taskId)).filter(item => include_completed || !item.done);
          const text = items.length
            ? items.map(item => item.done ? `- [x] ${item.title} (completed ${item.done})` : `- [ ] ${item.title}`).join("\n")
            : include_completed ? "The todo list is empty." : "Nothing left to do on the todo list.";
          return { content: [{ type: "text", text }] };
        } catch (e) {
          return { content: [{ type: "text", text: (e as Error).message }], isError: true };
        }
      },
      { annotations: { readOnlyHint: true }, alwaysLoad: true })
  };
}

/** The link that opens a workspace, or one of its conversations, in Hooivork */
export function linkTo(taskId: string, convId = "") {
  return conversationUrl(getBaseUrl(), { taskId, convId });
}

/** At most this many conversations are listed by default */
const defaultConversationLimit = 30;
/** The first prompt is cut off after this many characters */
const promptLength = 300;

/** Make a text a single line of at most `max` characters */
function oneLine(text: string, max: number) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Whether a conversation matches every word of a query: in its name, first prompt, id or Claude session id */
function matchesQuery(conv: Conversation, words: string[]) {
  const haystack = `${conv.name}\n${conv.prompt}\n${conv.id}\n${conv.sessionId}`.toLowerCase();
  return words.every(word => haystack.includes(word));
}

/** A conversation as list_conversations lists it */
function describeConversation(task: Task, conv: Conversation, own: { taskId: string; convId: string }) {
  return [
    `- ${conv.name || "(no name yet)"}${conv.id === own.convId ? " (this conversation)" : ""}`,
    `  link: ${linkTo(task.id, conv.id)}`,
    `  id: ${conv.id}`,
    `  workspace: ${task.title} (id ${task.id}${task.id === own.taskId ? ", this conversation's workspace" : ""})`,
    `  first prompt: ${oneLine(conv.prompt, promptLength) || "(none)"}`,
    `  started: ${conv.started}`,
    `  last message: ${conv.lastMessage ?? conv.started}`,
    `  folder: ${conv.cwd || conv.startFolder}`,
    ...conv.archived ? [`  archived: ${conv.archived}`] : [],
    `  session id: ${conv.sessionId || "(not started)"}`
  ].join("\n");
}

/** The workspace tools. taskId: the task the conversation belongs to, convId the conversation */
export function workspaceTools(taskId: string, convId = "") {
  return {
    listWorkspaces: tool("list_workspaces",
      "List all workspaces in Hooivork: their id (for draft_new_conversation), title, folders and number of conversations, and how many drafts for new conversations wait for the user.",
      {},
      async () => {
        try {
          const { tasks } = await readState();
          const lines = await Promise.all(tasks.map(async task => {
            const folders = task.folders.map(describeWorkFolder).join(", ");
            const conversations = task.conversations.filter(conv => !conv.archived).length;
            return [
              `- ${task.title}${task.id === taskId ? " (this conversation's workspace)" : ""}`,
              `  id: ${task.id}`,
              `  link: ${linkTo(task.id)}`,
              `  folders: ${folders || "none"}`,
              `  conversations: ${conversations}`,
              ...await countNewConversationDrafts(task.id).then(count => count ? [`  drafts for new conversations: ${count}`] : [])
            ].join("\n");
          }));
          return { content: [{ type: "text", text: lines.length ? lines.join("\n") : "There are no workspaces." }] };
        } catch (e) {
          return { content: [{ type: "text", text: (e as Error).message }], isError: true };
        }
      },
      { annotations: { readOnlyHint: true }, alwaysLoad: true }),
    listConversations: tool("list_conversations",
      "Find conversations in Hooivork, newest first (by their last message): their name, link, id, workspace, first prompt (shortened), when they started and had their last message, their folder, whether they're archived and their Claude session id. `query` searches the names and first prompts (all its words must occur), and also matches a conversation id or Claude session id, eg. the name of a transcript file in ~/.claude/projects (looked up by its id, an archived conversation is found too). Without workspace_id it searches all workspaces. Use the link to refer the user to a conversation, as a Markdown link.",
      {
        workspace_id: z.string().describe("Only the conversations of this workspace (an id from list_workspaces). Default: all workspaces").optional(),
        query: z.string().describe("Words that must all occur in the name or first prompt, or a conversation or session id").optional(),
        include_archived: z.boolean().describe("Also list archived conversations (default: no)").optional(),
        limit: z.number().int().positive().describe(`At most this many (default ${defaultConversationLimit})`).optional()
      },
      async ({ workspace_id, query, include_archived, limit }) => {
        try {
          const { tasks } = await readState();
          const target = workspace_id?.trim();
          if (target && !tasks.some(t => t.id === target))
            throw new Error(`There is no workspace with id '${target}': use list_workspaces for the ids`);
          const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
          /** Looked up by its id or session id: also when it's archived */
          const isExactId = (conv: Conversation) => words.length === 1 && (conv.id === words[0] || conv.sessionId === words[0]);
          const found = tasks.filter(task => !target || task.id === target)
            .flatMap(task => task.conversations.map(conv => ({ task, conv })))
            .filter(({ conv }) => conv.type !== "terminal" && (include_archived || !conv.archived || isExactId(conv)) && matchesQuery(conv, words))
            .sort((a, b) => (b.conv.lastMessage ?? b.conv.started).localeCompare(a.conv.lastMessage ?? a.conv.started));
          const max = limit ?? defaultConversationLimit;
          const shown = found.slice(0, max).map(({ task, conv }) => describeConversation(task, conv, { taskId, convId }));
          if (!shown.length)
            return { content: [{ type: "text", text: `No conversations found${include_archived ? "" : " (archived ones left out: use include_archived)"}.` }] };
          const more = found.length > max ? `\n\n${found.length - max} more: use a query or a higher limit.` : "";
          return { content: [{ type: "text", text: shown.join("\n") + more }] };
        } catch (e) {
          return { content: [{ type: "text", text: (e as Error).message }], isError: true };
        }
      },
      { annotations: { readOnlyHint: true }, alwaysLoad: true }),
    draftNewConversation: tool("draft_new_conversation",
      `Prepare a new conversation in a Hooivork workspace: adds a draft with the prompt to the workspace, shown to the user as a row named 'Draft #<number>' with the status Draft. It does NOT start the conversation or send the prompt: the user reviews it, may change it, and sends it (or discards it). The drafts that are there already are left as they are. The new conversation starts in the workspace's primary folder and doesn't see this conversation, so make the prompt complete on its own. To hand over files, pass their absolute paths in attachments (at most ${maxDraftFiles} regular files, ${maxDraftFileBytes / 1024 / 1024} MB each and ${maxDraftFilesBytes / 1024 / 1024} MB together): Hooivork copies them, and when the draft is sent adds the paths of its copies to the prompt (and sends images along), so don't refer to the originals in the prompt.`,
      {
        workspace_id: z.string().describe("The workspace's id, from list_workspaces. Defaults to this conversation's workspace").optional(),
        prompt: z.string().describe("The first message of the new conversation"),
        attachments: z.array(z.string()).describe("Absolute paths of files to hand over to the new conversation, copied into the draft").optional()
      },
      async ({ workspace_id, prompt, attachments }) => {
        try {
          const target = workspace_id?.trim() || taskId;
          const task = (await readState()).tasks.find(t => t.id === target);
          if (!task)
            throw new Error(`There is no workspace with id '${target}': use list_workspaces for the ids`);
          const { id, number, files } = await addNewConversationDraft(task.id, prompt, attachments);
          const attached = files.length ? ` with ${files.length === 1 ? "1 attached file" : `${files.length} attached files`}` : "";
          return { content: [{ type: "text", text: `The prompt is in Draft #${number}${attached}, a draft for a new conversation in workspace '${task.title}' (${linkTo(task.id)}). The user decides whether to send it. Its link, which opens the draft now and the conversation once the user sends it: ${linkTo(task.id, conversationIdOfDraft(id))}` }] };
        } catch (e) {
          return { content: [{ type: "text", text: (e as Error).message }], isError: true };
        }
      },
      { alwaysLoad: true })
  };
}

/** The archive_this_conversation tool. `archive` asks the runner to archive the conversation when the turn ends,
    and returns why it refuses ("" if it will) */
export function archiveTool(archive: () => string) {
  return tool("archive_this_conversation",
    "Archive this conversation in Hooivork: it becomes read-only and is hidden from the conversation list. ONLY call this when the user explicitly asks you to archive this conversation, never on your own initiative. Don't call it when the user's last request failed or isn't finished, when you still have a question for the user, or while background tasks run. It takes effect when your turn ends: end with a short final message that doesn't ask the user anything. It refuses (and tells why) when the conversation can't be archived now.",
    {},
    async () => {
      const refusal = archive();
      return refusal
        ? { content: [{ type: "text", text: refusal }], isError: true }
        : { content: [{ type: "text", text: "The conversation will be archived when this turn ends, unless the turn fails, a background task still runs or your final message asks the user something. End your turn now with a short final message, without questions." }] };
    },
    { alwaysLoad: true });
}

/** The server's instructions for a conversation: toolInstructions, and the conversation's own link */
export function instructionsFor(taskId: string, convId: string) {
  return `${toolInstructions}\n\nThis conversation's own link is ${linkTo(taskId, convId)}, and its workspace's ${linkTo(taskId)}.`;
}

/** The tool server for one Claude Code process. cwd is the folder it runs in, convId the conversation. `archive`:
    see archiveTool */
export function createToolServer({ cwd, taskId, convId, archive }: { cwd: string; taskId: string; convId: string; archive: () => string }) {
  return createSdkMcpServer({
    name: toolServerName,
    version: "1.0.0",
    instructions: instructionsFor(taskId, convId),
    tools: [showImageTool(cwd), ...Object.values(todoTools(taskId)), ...Object.values(workspaceTools(taskId, convId)), archiveTool(archive)]
  });
}
