/* Hooivork's own tools for Claude, as an in-process MCP server named "hooivork", created for each Claude Code process:
   - show_image puts an image file in the chat (imagetool.ts)
   - add_todo and list_todos work on the task's todo list, the user's todos and reminders (todos.ts)
   - list_workspaces lists all workspaces, draft_new_conversation adds a draft with a prompt to a workspace (a "Draft #<n>" row)
     for the user to send (or not): Claude can't start a conversation itself (drafts.ts)
   - archive_this_conversation archives the conversation when the turn ends, if the user asked for it
     (ConversationRunner.requestArchive)
   The instructions tell Claude what they are for. All of them are allowed without asking (see allowedTools) and
   always loaded, not deferred behind ToolSearch, so Claude knows it has them. */

import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { showImageTool } from "./imagetool.ts";
import { addNewConversationDraft, countNewConversationDrafts, maxDraftFileBytes, maxDraftFiles, maxDraftFilesBytes } from "./drafts.ts";
import { describeWorkFolder, readState } from "./state.ts";
import { addTodo, listTodos } from "./todos.ts";

export const toolServerName = "hooivork";
export const showImageToolName = `mcp__${toolServerName}__show_image`;

/** The tools that never need permission: they only read a file or the list of workspaces, or only change the task's
    todo list, add a draft for a new conversation or archive the conversation, which the user sees and can undo right away */
export const allowedTools = new Set(["show_image", "add_todo", "list_todos", "list_workspaces", "draft_new_conversation", "archive_this_conversation"].map(name => `mcp__${toolServerName}__${name}`));

export const toolInstructions = `This conversation runs in Hooivork, which shows it as a chat that belongs to a workspace (a piece of work with its own folders, conversations and todo list).

When you refer to a file (or a line in it), write a Markdown link with its path relative to the working folder, and the line as #L<number>, eg. [siterequest.ts:269](whtree/jssdk/router/src/siterequest.ts#L269) or [the config](etc/config.yml). The user can click it to see the file, its changes or open it in their editor. Use an absolute path for files in the workspace's other folders. Don't link files outside the workspace's folders.

The chat can show images. To show the user an image file (a screenshot, a chart, a generated picture), call show_image instead of writing a Markdown image link, which the chat can't display.

The workspace has a todo list, shown next to this conversation: the user's own todos and reminders for the workspace. Use add_todo:
- when the user asks you to remind them of something, or to put something on their todo list;
- on your own, for each step the user has to do themselves and must not forget. Typical ones from coding work: create or store a secret or token (eg. in a password manager), replace placeholder values in a config file, rotate a credential that leaked, run a command on a server, check something on the first deploy, follow up with someone, make a decision only they can make.

Before you end your turn, reread your reply. If it tells the user to do something themselves, call add_todo for each such step in that same turn, and say in your reply that you added it. Don't ask first, and don't only mention the step.

Don't put your own work steps there, track those with your own todo tool. Use list_todos when the user asks what is on their list or what they still have to do for the workspace.

Hooivork has other workspaces too. list_workspaces lists them all. To hand work to a new conversation in a workspace (this one or another), call draft_new_conversation with its prompt: that doesn't start the conversation, it puts the prompt in a draft the user sees in the workspace's conversation list, and the user decides whether to send it. Write the prompt so it stands on its own: the new conversation doesn't see this one.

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

/** The workspace tools. taskId: the task the conversation belongs to */
export function workspaceTools(taskId: string) {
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
          const { number, files } = await addNewConversationDraft(task.id, prompt, attachments);
          const attached = files.length ? ` with ${files.length === 1 ? "1 attached file" : `${files.length} attached files`}` : "";
          return { content: [{ type: "text", text: `The prompt is in Draft #${number}${attached}, a draft for a new conversation in workspace '${task.title}'. The user decides whether to send it.` }] };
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

/** The tool server for one Claude Code process. cwd is the folder it runs in. `archive`: see archiveTool */
export function createToolServer({ cwd, taskId, archive }: { cwd: string; taskId: string; archive: () => string }) {
  return createSdkMcpServer({
    name: toolServerName,
    version: "1.0.0",
    instructions: toolInstructions,
    tools: [showImageTool(cwd), ...Object.values(todoTools(taskId)), ...Object.values(workspaceTools(taskId)), archiveTool(archive)]
  });
}
