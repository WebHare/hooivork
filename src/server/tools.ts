/* Hooivork's own tools for Claude, as an in-process MCP server named "hooivork", created for each Claude Code process:
   - show_image puts an image file in the chat (imagetool.ts)
   - add_todo and list_todos work on the task's todo list, the user's todos and reminders (todos.ts)
   - archive_this_conversation archives the conversation when the turn ends, if the user asked for it
     (ConversationRunner.requestArchive)
   The instructions tell Claude what they are for. All of them are allowed without asking (see allowedTools) and
   always loaded, not deferred behind ToolSearch, so Claude knows it has them. */

import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { showImageTool } from "./imagetool.ts";
import { addTodo, listTodos } from "./todos.ts";

export const toolServerName = "hooivork";
export const showImageToolName = `mcp__${toolServerName}__show_image`;

/** The tools that never need permission: they only read a file, or only change the task's todo list or archive the
    conversation, which the user sees and can undo right away */
export const allowedTools = new Set(["show_image", "add_todo", "list_todos", "archive_this_conversation"].map(name => `mcp__${toolServerName}__${name}`));

export const toolInstructions = `This conversation runs in Hooivork, which shows it as a chat that belongs to a workspace (a piece of work with its own folders, conversations and todo list).

The chat can show images. To show the user an image file (a screenshot, a chart, a generated picture), call show_image instead of writing a Markdown image link, which the chat can't display.

The workspace has a todo list, shown next to this conversation: the user's own todos and reminders for the workspace. Use add_todo:
- when the user asks you to remind them of something, or to put something on their todo list;
- on your own, for something important the user has to do themselves and must not forget, eg. a manual step after a deploy, a follow-up with someone, a decision only they can make. Tell them you added it.
Don't put your own work steps there, track those with your own todo tool. Use list_todos when the user asks what is on their list or what they still have to do for the workspace.

When the user explicitly asks you to archive this conversation, call archive_this_conversation. Never archive on your own initiative.`;

/** The todo tools, for the task the conversation belongs to */
export function todoTools(taskId: string) {
  return {
    addTodo: tool("add_todo",
      "Add an item to the user's todo list of this workspace, which they see next to this conversation in Hooivork. For the user's todos and reminders: when they ask you to remind them of something or to add something to their list, or on your own for something important they have to do themselves and must not forget. Not for your own work steps. Items have no due date or time: if when matters, say it in the title.",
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
    tools: [showImageTool(cwd), ...Object.values(todoTools(taskId)), archiveTool(archive)]
  });
}
