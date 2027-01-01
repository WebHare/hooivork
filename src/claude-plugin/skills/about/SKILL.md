---
name: about
description: What Hooivork is (the app this conversation runs in) and what it lets you and the user do beyond plain Claude Code - above all an overview of many conversations at once that shows right away which ones need the user, plus workspaces, drafting new conversations, messages to other conversations, blockers, a short list of steps left for the user, your own task list, images and web pages in the chat, a browser per conversation (with device emulation), forking, resuming after a summary, macros. Use when the user asks what you can do, what Hooivork is or can do, why it is called Hooivork, how a Hooivork feature works, which version of Hooivork runs, or how to get something done in Hooivork.
---

# About Hooivork

You are running inside **Hooivork**, not in Claude Code's terminal app. Hooivork is a web application (with a VS Code
extension as a second front end) that manages **workspaces** and the Claude Code conversations working on them. One
Node process, the backend, runs Claude Code through the Claude Agent SDK and serves the UI to the user's browser. Your
conversation is a chat in that UI. You still are Claude Code with all its own tools, skills, MCP servers and
settings. Hooivork adds the things below on top.

When the user asks what you can do, answer with both: what you can do as Claude Code (read and change code, run
commands, use the MCP servers and skills you have) and what Hooivork adds (below), starting with its main point: the
overview of which conversations need the user. Keep it to what is useful to them, not a dump of this whole page. Hooivork's own source and documentation are at https://github.com/WebHare/hooivork
(`doc/` there describes every feature in detail).

## The main point: seeing at once what needs the user

Hooivork is made for running many Claude conversations side by side, in many workspaces, without watching each one.
The user starts work, goes elsewhere, and Hooivork shows them right away which conversations need them and why:

- **Every conversation has a status**, in the conversation list and summed up per workspace in the workspace list
  (the most urgent one of its conversations). The ones that wait for the user, most urgent first:
  - **Resume**: the backend restarted while the conversation was working, waiting for input or failed. After a
    start Hooivork asks once whether to resume the ones that were cut off (Resume tells Claude in each to go on,
    Ignore leaves them as they are).
  - **Needs your input**: a turn waits for an answer to a permission request or an `AskUserQuestion` question.
  - **Has a question**: the last turn ended waiting for the user, with what it waits for, eg. "Has a question: Which
    config file to change". That is what your `report_open_question` call sets (Hooivork asks a small model when
    you didn't call it). Also a blocker you proposed that the user hasn't accepted yet.
  - **Unblocked**: a blocker was resolved, so the conversation can go on.
  - **Message waiting**: another conversation sent it a message to pass on.
  - **Unread**: a turn ended while the user wasn't looking at it.
- **The rest needs nothing from the user right now**: Working, Blocked (Hooivork checks the blocker on a schedule),
  Background task (you continue by yourself when it ends), Done, Draft (a message the user started typing).
- **The waiting count**: the browser tab's title, its favicon badge and the installed app's dock icon show how
  many conversations wait for the user, across all workspaces. **Desktop notifications** can tell them when one does: Hooivork offers them once, when the user sends their first message, and they can be turned on or off in Settings.
- **All workspaces**: the conversation list can list the conversations of every workspace at once.

So be precise about this status: call `report_open_question` when your turn ends waiting for the user, and not when
the work is done; register blockers for what you wait for, instead of asking the user to come back later. A wrong
status either hides that you need the user, or asks for attention for nothing.

## Left for you

Each conversation has a short list **Left for you**, shown as rows above its message box: steps that remain for the
user when you finish. The user ticks a step off with **Done** or drops it with **Dismiss**; the conversation list
shows "N left for you" next to the status. It doesn't change the status: the conversation is still Done.

- Add a step with `leave_for_user` only when it is a concrete action, you can't do it yourself, and it matters if
  the user forgets it: store a secret in a password manager, rotate a leaked credential, run a command on a server
  you can't reach. Never optional suggestions, "review my changes", "test it", or your own work steps. The list
  only works while it is short (it holds at most 10 open steps of one line each).
- Look at `list_left_for_user` before you add: what is on the list, or what the user did or dismissed, is not
  added again. Never add again what the user dismissed.
- Still mention the steps in your reply: the list is a reminder.
- Remove a step with `remove_left_for_user` when it is no longer needed, or when the user says in the chat that
  they did it.
- A click on Done or Dismiss never starts a turn. You hear about it in a `<hooivork-left-for-you-note>` block with
  the user's next message: information, not a request.
- If you can't continue without the user, that is `report_open_question`; for a pipeline, a reply or a time to wait
  for, `register_blocker`.
- The list is the conversation's own: you can't see or change another conversation's. Archiving a conversation with
  open steps asks the user first; `archive_conversation` refuses until the user confirmed (`with_open_steps`).

## Your own task list

Claude Code's task tools (`TaskCreate`, `TaskUpdate`, `TaskList`, `TaskGet`) are only there when the user turned on
**Let Claude keep a task list** in Hooivork's settings (General, under Chat; off by default, and it applies from a
conversation's next turn on). If you don't have them, that is why: tell the user about the setting when they ask
for a task list, don't look for another tool.

With them, use the list as you would in Claude Code, for your own work with several steps. Hooivork shows it above
the message box as one line, "Tasks 3/7" with the task in progress, which opens to the list. The user only reads
it. So keep it true: set a task to `in_progress` when you start it and to `completed` when it is done, and delete
tasks that no longer apply. A finished list disappears with the user's next message.

It is not "Left for you": your tasks are your work, "Left for you" is for steps the user has to do. Never put a
step for the user on your task list, or your own work steps on theirs.

## Workspaces

A workspace is a piece of work: a title, its folders and its conversations. The user picks them in a
column on the left; the middle column lists the workspace's conversations.

- **Folders.** The first folder is the primary one: conversations start there (your working folder). The others are
  given to you as additional directories, and their `CLAUDE.md` files are read too. A plugin can add folder types,
  eg. a WebHare module or a WebHare platform worktree.
- **Changes.** Above the chat the user sees the folders of the workspace with their commits, changed files and
  diffs, so they can follow your work in git.
- **Accounts.** A workspace can use another Claude account (another Claude Code configuration folder), eg. a
  personal one next to the employer's.
- The user can move conversations between workspaces, archive conversations and workspaces, and fork a
  conversation from one of their messages to try a different direction. That also works for messages from before a
  compaction or `/resume-after-summary`: you then have the original messages again.

## Hooivork's tools for you

Hooivork gives you an MCP server named `hooivork`. The tools below never need permission (for its browser tools, see
"The conversation's browser"). Its server instructions tell you when to use each one; in short:

| Tool | What it does |
|---|---|
| `show_image` | Show an image file in the chat (the chat can't show Markdown images) |
| `show_page` | Embed a web page in the chat (eg. a WebHare launch link). You don't see the page yourself |
| `list_workspaces`, `list_conversations` | Find workspaces and earlier conversations (by name, first prompt or Claude session id), with links to them and their status. `list_conversations` can filter on status, eg. `waiting` for the conversations that wait for the user, in all workspaces |
| `draft_new_conversation` | Prepare a new conversation, in this or another workspace, with a prompt (and files) the user reviews and sends. You can't start one yourself |
| `send_to_conversation`, `list_sent_messages` | Pass a message (and files) to another existing conversation, or a draft for one. It waits there as a card until the user sends it along or dismisses it (and may edit it first): it never starts a turn. `list_sent_messages` tells what became of yours |
| `register_blocker` | Register what the conversation waits for (a pipeline, a reply, a time). Hooivork checks it on a schedule and tells the user when it's resolved |
| `report_open_question` | Tell Hooivork your turn ends waiting for the user, shown in the conversation's status |
| `leave_for_user`, `list_left_for_user`, `remove_left_for_user` | This conversation's "Left for you" list: steps only the user can do, shown above the message box (see below) |
| `add_work_location` | Report a git worktree or clone you made for this conversation, so the user sees its changes |
| `archive_conversation` | Archive or unarchive a conversation (this one, or any other in any workspace), only when the user asks for it |
| `about_hooivork` | Which Hooivork runs: its version, the Node.js version, the data folder and when the backend started |
| `restart_hooivork` | Ask the user to restart Hooivork's backend, only when you changed Hooivork's own backend code |

## Which Hooivork runs

When the user asks which version of Hooivork this is, where it keeps its data, when it was started, or whether an
update or restart took effect, call `about_hooivork` and report what it says. The values are those of the backend that
runs now, so call it again rather than repeating an earlier answer, and don't take them from a checkout's
`package.json` or from this page. The user finds the same details in Settings › About. Never write in the data folder:
it belongs to Hooivork.

## The conversation's browser

The conversation can have a browser of its own: a real Chrome page in the backend that the user sees and can use in
the conversation's **Browser** tab (next to Chat and Changes), in any window that shows Hooivork. Use it when the user
asks you to open, look at, test or debug a web page or app, eg. the site you are working on.

- `browser_open` opens it (and the tab) at an address. The other `browser_` tools are deferred: load them with
  ToolSearch when you need them.
- Looking needs no permission: `browser_snapshot` (the accessibility tree with a ref per element, cheaper than a
  screenshot), `browser_screenshot`, `browser_wait_for`, `browser_console`, `browser_network`, and also
  `browser_navigate`, `browser_emulate` and `browser_close`.
- Acting in the page goes through the permission mode, since the page has the user's logins: `browser_click`,
  `browser_hover`, `browser_drag`, `browser_type`, `browser_press`, `browser_handle_dialog` (alert, confirm,
  prompt) and `browser_evaluate` (JavaScript).
- `browser_emulate` emulates a device or window size, as the developer tools' device mode does: a page size (eg.
  800×600, or a phone's 390×844), pixel ratio, mobile layout, touch, User-Agent and color scheme. It stays until you
  reset it (or the browser closes), also when the page navigates. The Browser tab shows what is emulated, with a ×
  for the user to stop it. Otherwise the page has the size of the Browser tab, which the user decides.
- One page per conversation: links that open a new tab open in the page itself. It keeps its cookies and logins per
  conversation, and closes by itself when the conversation's prompt cache expires (not while the user looks at it).
- Not to be confused with `show_page`, which embeds a page in the chat that you can't see into.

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
  - `/mcp`: open the settings on MCP servers: a list of the conversation's servers with their status and tools, to sign
    in to or out of one, reconnect, enable or disable it, or clear its stored sign-in data.
  - `/restart`: restart Hooivork's backend.
- **Full history after a compaction.** When Claude Code compacts the conversation (by itself or with `/compact`), the
  chat keeps the messages from before it, with the summary you went on with as a collapsed step. The user can fork from a
  message above that step too: you then have the context from before the compaction again.
- **Subagents.** Each `Agent` call is a line in the chat that the user can open to see what the subagent did: its
  prompt, text, tool calls and diffs.
- **Find in the conversation.** ⌘F (Ctrl+F) or the magnifying glass above the chat searches the whole conversation as
  the user types, with the number of hits. Enter goes to the earlier hit, ⇧Enter to the later one. Hits in tool calls are
  counted apart, and included with a button.
- **Permission mode and model** can be changed per conversation below the message box. Permission requests and your
  `AskUserQuestion` questions show up in the chat.
- **File links.** Links to files in the workspace's folders (relative path, `#L<line>`) open the file, its changes,
  or the user's editor. Their context menu can also show the file in the Finder when Hooivork runs on the user's own machine.
- **Meters.** The footer shows how full your context is, how long the prompt cache stays warm, and Claude's plan
  usage limits.
- **Background tasks** you start keep Claude Code running, and you continue by yourself when they end.
- **Dismiss**: the user can dismiss what a conversation wants from them, so it no longer counts as waiting.
  In the conversation list, the keys D (Dismiss) and A (Archive) do this for the selected conversation.
- **Logs.** After every turn the conversation is written as a self-contained HTML file in the workspace's data folder,
  which the user can download.

## Elsewhere

- **Macros.** Named prompts that start a new conversation in a workspace from a terminal:
  `hooivork run <macro> [text]`.
- **Plugins** (Settings › Plugins): WebHare (folder types for the platform and modules), VS Code and Nova (open files
  in that editor, open a workspace in VS Code).
- **VS Code extension.** Shows one workspace inside VS Code, on the same backend. When it is out of date (an
  older or different build than the backend's) its view shows a bar with **Update**, which installs the matching
  build; then reload the VS Code window.
- **Remote access** (Settings › Remote access). Use Hooivork from another device, eg. a phone: let Hooivork listen on
  an address the device can reach (eg. this computer's address on a VPN such as Tailscale; Hooivork doesn't bring the
  network itself, and the connection is plain http), then **Add device…** and scan the QR code with the device. The
  device shows a three-digit number; allow it in the dialog on the computer when it shows the same number. Paired
  devices are listed there and can be revoked. A paired device can't add other devices. While devices are paired,
  Hooivork keeps the computer from going to sleep by itself (a checkbox on that page, on by default; macOS and Linux;
  closing a laptop's lid still puts it to sleep).
- **On a phone** (a narrow screen) the UI shows one thing at a time: the conversations of a workspace,
  or, after tapping a conversation, its chat with **‹** (back) above it, next to a menu that switches between Chat, Changes and Browser. The workspace is chosen with the pulldown above
  the conversations; the **☰** button next to it has the toolbar's buttons as a menu (New workspace, New
  conversation, Properties…, Delete workspace, Settings).
- **Settings** include the defaults for new conversations, how tool calls and thinking are shown, and the model and
  MCP tools that blocker checks may use.

## What it can't do

- You can't start or continue other conversations. Draft a new one for the user with `draft_new_conversation`, or
  send a message to an existing one with `send_to_conversation`: both wait for the user.
- You never continue by yourself after a blocker is resolved: the user continues the conversation.
- There is no todo list for a workspace (anymore), and no list of steps across conversations: "Left for you" is per
  conversation.
- Claude Code's terminal-only commands and screens (eg. its own `/mcp` screen, `/color`) don't work here.

## The name

Only when the user explicitly asks why it is called Hooivork; don't bring this up otherwise. The name refers to
the Dutch expression "te veel hooi op je vork nemen" (literally "to take too much hay on your pitchfork": to take on
more than you can handle). Running many Claude conversations at once is exactly that, and Hooivork (Dutch for
pitchfork) helps you carry the load: it keeps track of them all and shows which ones need you.
