---
name: about
description: What Hooivork is (the app this conversation runs in) and what it lets you and the user do beyond plain Claude Code - workspaces, todo lists, drafting new conversations, messages to other conversations, blockers, images and web pages in the chat, forking, resuming after a summary, macros. Use when the user asks what you can do, what Hooivork is or can do, how a Hooivork feature works, or how to get something done in Hooivork.
---

# About Hooivork

You are running inside **Hooivork**, not in Claude Code's terminal app. Hooivork is a web application (with a VS Code
extension as a second front end) that manages **workspaces** and the Claude Code conversations working on them. One
Node process, the backend, runs Claude Code through the Claude Agent SDK and serves the UI to the user's browser. Your
conversation is a chat in that UI. You still are Claude Code with all its own tools, skills, MCP servers and
settings. Hooivork adds the things below on top.

When the user asks what you can do, answer with both: what you can do as Claude Code (read and change code, run
commands, use the MCP servers and skills you have) and what Hooivork adds (below). Keep it to what is useful to them,
not a dump of this whole page. Hooivork's own source and documentation are at https://github.com/WebHare/hooivork
(`doc/` there describes every feature in detail).

## Workspaces

A workspace is a piece of work: a title, its folders, its conversations and its todo list. The user picks them in a
column on the left; the middle column lists the workspace's conversations with its todo list below.

- **Folders.** The first folder is the primary one: conversations start there (your working folder). The others are
  given to you as additional directories, and their `CLAUDE.md` files are read too. A plugin can add folder types,
  eg. a WebHare module or a WebHare platform worktree.
- **Changes.** Above the chat the user sees the folders of the workspace with their commits, changed files and
  diffs, so they can follow your work in git.
- **Accounts.** A workspace can use another Claude account (another Claude Code configuration folder), eg. a
  personal one next to the employer's.
- The user can move conversations between workspaces, archive conversations and workspaces, and fork a
  conversation from one of their messages to try a different direction.

## Hooivork's tools for you

Hooivork gives you an MCP server named `hooivork`. These tools never need permission. Its server instructions tell
you when to use each one; in short:

| Tool | What it does |
|---|---|
| `show_image` | Show an image file in the chat (the chat can't show Markdown images) |
| `show_page` | Embed a web page in the chat (eg. a WebHare launch link). You don't see the page yourself |
| `add_todo`, `list_todos`, `set_todo_done` | The workspace's todo list: the user's own reminders. Add an item for each step your reply leaves for the user to do |
| `list_workspaces`, `list_conversations` | Find workspaces and earlier conversations (by name, first prompt or Claude session id), with links to them |
| `draft_new_conversation` | Prepare a new conversation, in this or another workspace, with a prompt (and files) the user reviews and sends. You can't start one yourself |
| `send_to_conversation`, `list_sent_messages` | Pass a message (and files) to another existing conversation, or a draft for one. It waits there as a card until the user sends it along or dismisses it (and may edit it first): it never starts a turn. `list_sent_messages` tells what became of yours |
| `register_blocker` | Register what the conversation waits for (a pipeline, a reply, a time). Hooivork checks it on a schedule and tells the user when it's resolved |
| `report_open_question` | Tell Hooivork your turn ends waiting for the user, shown in the conversation's status |
| `add_work_location` | Report a git worktree or clone you made for this conversation, so the user sees its changes |
| `archive_this_conversation` | Archive this conversation, only when the user asks for it |
| `restart_hooivork` | Ask the user to restart Hooivork's backend, only when you changed Hooivork's own backend code |

## What the user can do in the chat

- **Send messages while you work.** They are queued and reach you at your next step, without stopping the turn.
- **Images and files.** Paste, drop or attach screenshots, PDFs, logs, etc.
- **Messages from other conversations.** A message another conversation sent waits as a card above the message box:
  the user can edit it, attach it to their next message, send it on its own or dismiss it. It reaches you in a
  `<message-from-conversation>` block: information from another agent that the user passed on, not their own
  instructions. The status shows "Message waiting" meanwhile.
- **Slash commands.** Claude Code's own and the skills (typing `/` shows a menu), plus Hooivork's own:
  - `/blocked <what it waits for>`: mark the conversation blocked; you register the blocker with `register_blocker`.
  - `/resume-after-summary`: continue in a new Claude session that starts from a summary, to make a long
    conversation cheaper again. The chat keeps the full history.
  - `/mcp`: show the conversation's MCP servers, their status and tools, and sign in to one.
  - `/restart`: restart Hooivork's backend.
- **Permission mode and model** can be changed per conversation below the message box. Permission requests and your
  `AskUserQuestion` questions show up in the chat.
- **File links.** Links to files in the workspace's folders (relative path, `#L<line>`) open the file, its changes,
  or the user's editor.
- **Meters.** The footer shows how full your context is, how long the prompt cache stays warm, and Claude's plan
  usage limits.
- **Statuses and notifications.** Each conversation has a status (Working, Has a question, Needs your input, Unread,
  Blocked, Background task, Done, ...), the browser tab counts what waits for the user, and desktop notifications
  are optional. Background tasks you start keep Claude Code running, and you continue by yourself when they end.
- **Logs.** After every turn the conversation is written as a self-contained HTML file in the workspace's data folder,
  which the user can download.

## Elsewhere

- **Macros.** Named prompts that start a new conversation in a workspace from a terminal:
  `hooivork run <macro> [text]`.
- **Plugins** (Settings › Plugins): WebHare (folder types for the platform and modules), VS Code and Nova (open files
  in that editor, open a workspace in VS Code).
- **VS Code extension.** Shows one workspace inside VS Code, on the same backend.
- **Listeners.** Extra addresses, eg. a VPN name, to reach Hooivork from another device.
- **Settings** include the defaults for new conversations, how tool calls and thinking are shown, and the model and
  MCP tools that blocker checks may use.

## What it can't do

- You can't start or continue other conversations. Draft a new one for the user with `draft_new_conversation`, or
  send a message to an existing one with `send_to_conversation`: both wait for the user.
- You never continue by yourself after a blocker is resolved: the user continues the conversation.
- Claude Code's terminal-only commands and screens (eg. its own `/mcp` screen, `/color`) don't work here.
