# Architecture

```
launcher (node src/server/launcher.ts) ──IPC (fd 3)── starts, restarts
                                                     ▼
browser ──HTTP + WebSocket──▶ backend (src/server/main.ts)
VS Code webview ─▶ extension ─┘
                               ├─ conversations.ts  Claude turns (Claude Agent SDK), their HTML logs
                               ├─ api.ts            POST /api/<call>
                               ├─ http.ts           GET /conversation-log/… (and the access control)
                               ├─ push.ts           WebSocket /ws
                               ├─ browser.ts        the conversations' browsers ──▶ headless Chrome (one per open browser)
                               └─ the UI            dist/client, or in development ──▶ Vite (subprocess)
```

## One backend process

`src/server/main.ts` is the whole backend: it runs the Claude turns, serves the API and the
WebSocket, and hosts the UI. Node runs the TypeScript sources directly, there is no build step for the backend.

Everything that is alive lives in this process, so **restarting it cuts off running Claude turns**. Nothing is
lost on disk: conversations can be continued (see [conversations.md](conversations.md)).

On SIGINT, SIGTERM or SIGHUP it aborts the running turns, stops Vite, closes the conversations' browsers (see
[browser.md](browser.md)) and exits.

### Restarting the backend

The backend can restart itself, eg. to load a new version: the **Restart backend** button on the About page of the
Settings dialog (see [settings.md](settings.md)), the `/restart` command in the message box (see below), the API
call `restartBackend`.

- `npm run dev`, `npm start` and the `hooivork` command don't run `main.ts` themselves but the **launcher**
  (`launcher.ts`). It starts the backend as its child process, with the same arguments, and with Node's IPC channel
  on file descriptor 3 (`stdio: inherit, inherit, inherit, ipc`). The backend's output is the launcher's output.
- To restart, the backend sends `{ type: "restart" }` over that channel, and once the launcher has it, stops as on
  SIGTERM (`restart.ts`). When the backend exits after that, the launcher starts it again. A backend that exits
  without that message (it stopped, or crashed) ends the launcher too, with its exit code: the launcher never
  restarts a crashed backend by itself.
- SIGINT, SIGTERM and SIGHUP to the launcher are passed on to the backend; the launcher exits once the backend has
  stopped. When the launcher disappears (eg. killed with SIGKILL) the IPC channel closes and the backend stops too,
  so it never keeps the port without a launcher.
- The launcher imports nothing of the backend: it is the one process that lives on through a restart, so changes to
  the backend all apply after one, but changes to `launcher.ts` itself only after stopping and starting by hand.
- The Electron app (`electron/src/main.ts`, see [electron.md](electron.md)) takes the launcher's place when Hooivork
  runs in it: it starts the backend the same way and handles `restart` the same, and the channel also carries the
  messages for the conversations' browsers (`src/shared/electron.ts`).
- A backend started without the launcher (`node src/server/main.ts`) has no channel: it can't restart itself. The
  About page says so and disables the button, and `restartBackend` fails.

#### The /restart command

Sending `/restart` in the message box (of a conversation, or the box that starts a new one) restarts the backend and
reloads the page, instead of sending it to Claude. Only the command on its own counts (spaces around it are fine): a
message that merely starts with `/restart`, or has images attached, goes to Claude as usual. Claude Code's own
`/restart` only works in its interactive terminal app, never through the SDK, so this hides nothing.

- When nothing is working (`getRestartImpact` finds no conversation with a running turn or background task), it
  restarts right away, without asking.
- Otherwise it asks first, like the About page's button, in a modal dialog **Restart Hooivork?** like the one for Claude's request (see below,
  `askToRestart` in `restart.ts`, shown by `RestartRequestDialog`): what a restart does, and what it would
  interrupt, with the names of the conversations still working, kept up to date while the dialog is open.
  **Restart now** goes on, Cancel keeps `/restart` in the message box. While Claude's request is shown, it waits
  for that one to be answered first.
- It clears the message box (and waits for that draft to be saved) before it restarts, then waits for the new
  backend (its start time differs) and reloads the page, so the UI also picks up client changes that hot reloading
  doesn't. When no new backend answers within a minute, it shows an error.
- A backend that can't restart itself (not started by the launcher) gives an error, and the message stays.
- It is handled in the browser: `src/hooivork.yaml` names `restartCommand` in `restart.ts` as its entrypoint, which
  the message box runs (see [commands.md](commands.md)); the backend's `sendMessage` doesn't know it.

#### Claude asks for a restart

When Claude works on Hooivork itself and changed its backend, it asks for a restart with its `restart_hooivork` tool
and a reason (see [conversations.md](conversations.md)). The restart is always up to the user:

- The request (the reason, and the conversation and workspace that asked) is kept in memory (`restart.ts`) and
  pushed to every browser (`restart.request`); a browser that connects later fetches it (`getRestartRequest`).
- The tool call waits for the answer, so the turn that asked keeps running meanwhile.
- Every browser shows a modal dialog **Restart Hooivork?** with the reason, who asked, and what a restart would
  interrupt besides the conversation that asked (`getRestartImpact`): how many other conversations are still
  working (a running turn, also one that waits for an answer, or a Claude Code background task that outlived its
  turn), with their names. That is fetched again whenever the
  statuses change (the `changed` push), so it stays up to date while the dialog is open.
- **Restart now** restarts the backend as the About page's button does: that cuts off the turn that asked too, and
  the new backend has no request.
- **Cancel** (or Esc) answers the request in every browser (`dismissRestartRequest`), and the tool call returns
  that the user cancelled, so Claude can go on.
- A newer request replaces an older one: the older tool call returns that another conversation asked after it.
- When the tool call that asked is stopped (eg. Stop on its turn), it stops waiting, but the dialog stays: the
  backend change still needs the restart, and the user answers it.
- The VS Code extension's webview doesn't show the dialog.

| File | Purpose |
|---|---|
| `launcher.ts` | What the commands start: runs `main.ts` as a child process, and starts it again when it asks for that (see "Restarting the backend"), or runs a command with `cli.ts` |
| `cli.ts` | The commands of `hooivork`, eg. `hooivork run <macro>`: parses them and calls the API of the backend that runs (see "The command line") |
| `main.ts` | Startup, the HTTP server, the WebSocket's upgrade requests, shutdown |
| `http.ts` | The HTTP requests: the access control for every one of them, the pairing of a device, then the API, the download of a conversation's log, and the UI |
| `restart.ts` | Asking the launcher for a restart, whether the backend runs under it, and Claude's pending request for a restart |
| `config.ts` | The paths in `~/.hooivork/`, `config.yml`, validation of ids that become paths, the backend's address for links |
| `auth.ts` | The access token and the Host/Origin checks |
| `devices.ts` | The paired devices: pairing with a code and a number, and the session each device gets (see "Paired devices" below) |
| `listeners.ts` | The extra addresses to listen on (the `listeners` setting, see settings.md): starting and stopping them |
| `keepawake.ts` | Keeps this computer from going to sleep by itself while devices are paired (the `keepAwake` setting, see settings.md) |
| `state.ts` | `workspaces.yml` and each workspace's `conversations.yml`: reading them (kept in memory), and updating them one update at a time |
| `settings.ts` | `settings.yml`: the global settings (see settings.md) |
| `accounts.ts` | Claude accounts: the configuration folder of a workspace and a conversation, and reading transcripts from the right folder (see "Accounts" in settings.md) |
| `api.ts` | The API for the UI |
| `convstatus.ts` | A conversation's status (Working, Has a question, Done, …), whether it waits for you, and archiving and unarchiving a conversation: for the API and Claude's tools |
| `push.ts` | The WebSocket: what the backend pushes |
| `conversations.ts` | Runs Claude turns and keeps their live state |
| `turnoutcome.ts` | After a turn: asks Haiku whether Claude's final message waits for the user |
| `commands.ts` | Hooivork's own slash commands: reads `src/hooivork.yaml`, finds the command a message is and loads its entrypoint (see [commands.md](commands.md)) |
| `slashcommands.ts` | The commands and skills Claude Code offers in a folder, for the menu of the message box (see "Slash commands" in conversations.md) |
| `summaryresume.ts`, `summarizer.ts` | `/resume-after-summary`: the command, the message a new session starts with and what is kept of each time it was used; and asking Haiku for the summary of a transcript (see "Resuming after a summary" in conversations.md) |
| `blockers.ts` | Blockers and the `/blocked` command: what a conversation waits for, checked on a schedule by a query() without the conversation's context (see "Blockers" in conversations.md) |
| `readonlycommands.ts` | The shell commands a blocker check may run: git, gh, glab and curl commands that only read (see "Blockers" in conversations.md) |
| `mcptools.ts` | Lists MCP servers and their tools: those of the Claude Code settings, to opt in to tools for blocker checks in the settings, and those of a conversation, for `/mcp`, which can also change them (reconnect, enable, disable, sign out, clear) |
| `mcpsignin.ts` | Signs in to an MCP server from the MCP servers page of the settings: has a Claude Code do the OAuth flow, and hands it the address the provider sends the browser back to |
| `tools.ts` | Hooivork's own tools for Claude (an in-process MCP server): `show_image`, `show_page`, `list_workspaces`, `list_conversations`, `draft_new_conversation`, `send_to_conversation`, `list_sent_messages`, `archive_conversation`, `report_open_question`, `register_blocker`, `leave_for_user`, `list_left_for_user`, `remove_left_for_user`, `add_work_location`, `about_hooivork`, `restart_hooivork` |
| `about.ts` | What runs (version, Node.js, data folder, start time), for the About page and the `about_hooivork` tool |
| `claudetasks.ts` | Claude's own task list: the setting `claudeTasks` as options for Claude Code, and the list worked out from the transcript (see "Claude's task list" in conversations.md) |
| `leftforuser.ts` | "Left for you": the steps only the user can do that Claude leaves in a conversation, what the user does with them, and the note that tells Claude (see "Left for you" in conversations.md) |
| `inbox.ts` | Messages between conversations (`send_to_conversation`): `inbox.yml`, what the user does with them, the blocks Claude gets them in, and what the sender is told (see "Messages between conversations" in conversations.md) |
| `worklocations.ts` | A conversation's work locations: the git checkouts Claude listed for its work (see ui.md) |
| `folders.ts` | The folders of a workspace as the folder list shows them: its folders and the work locations of a conversation, and whether each is a git checkout |
| `git.ts` | The commit list of a checkout (its commits since origin/main, and whether it has unstaged or staged changes), the changed files of one of its entries (unstaged, staged or a commit) and the diff of one of them, for the Changes tab of a conversation (see ui.md). Only the workspace's own folders and changed files |
| `imagetool.ts` | `show_image`: loading the image |
| `pagetool.ts` | `show_page`: checking the address (`src/shared/pages.ts`). The chat draws the page from the call (`src/client/chat/PageFrame.tsx`) |
| `promptfiles.ts` | The files sent along with a message: checking them, storing them with the conversation and telling Claude their paths (see "Files in a message" in conversations.md) |
| `chatmodel.ts` | Turns a Claude transcript into chat items with HTML, with the work of its subagents below their Agent calls |
| `tooldiff.ts` | The diff of an edit tool call (Edit, MultiEdit, Write), from its stored patch or its input, for the chat and the log |
| `editpatches.ts` | Reads the patches of edit tool calls from a transcript file (also a subagent's), which the SDK leaves out |
| `contextstats.ts` | How full a conversation's context is and when its prompt cache expires, from its transcript |
| `turnusage.ts` | The tokens and estimated cost of each turn of a conversation and of all turns up to it, subagents included |
| `models.ts` | What Hooivork knows per model: Anthropic's API prices (to estimate what a response costs) and the context window, from the table or as Claude Code last reported it (`models.json`) |
| `filelinks.ts` | File references in the chat: resolving links to files in the work folders, and reading those files and their diffs for the inline viewer, only inside the work folders (see "File references in the chat" in ui.md) |
| `chatlog.ts` | Writes each Claude conversation as a self-contained HTML file into its workspace's folder, and reads it back to download (see "The log in the workspace's folder" in conversations.md) |
| `claude.ts` | The environment for Claude, checking that it can start, opening macOS Terminal to log in |
| `usage.ts` | Claude's plan usage limits for the usage meter, fetched from Claude Code (see usage.md) |
| `updates.ts` | The update indicator: how Hooivork's own git checkout compares to its main branch, and fetching that branch from GitHub (see "The update indicator" in ui.md) |
| `plugins.ts` | The plugin interface, enabling plugins and their settings (`plugins.yml`) |
| `browser.ts` | The conversations' browsers: a headless Chrome per conversation with an open browser, its screencast and the user's input (see [browser.md](browser.md)) |
| `browserexpiry.ts` | When a conversation's browser closes by itself: when its prompt cache expires |
| `electronbrowser.ts` | In the Electron app: the conversations' browsers are views in its window, driven over CDP through the app (see [electron.md](electron.md)) |
| `browsertools.ts` | Claude's `browser_` tools on the conversation's browser |
| `vite.ts` | Development: the Vite subprocess and the proxy to it |

## The UI

A React application (`src/client`), built by Vite.

- **Production** (`npm start`, or `hooivork` when installed from npm): the backend serves the build in
  `dist/client` (made by `npm run build`).
  After an update, opening Hooivork must show the new UI: the page is sent with `Cache-Control: no-cache`, so the
  browser asks every time whether it changed (`createUIHandler` in `http.ts`). The files in `assets/` have a hash in
  their name and stay in the cache. The Electron app also clears its cache when it starts, as versions before this
  didn't send that header.
- **Development** (`npm run dev`, the `--dev` flag): the backend starts the Vite dev server as a subprocess on a
  free port and passes every request that isn't for the API or `/ws` on to it, including Vite's own WebSocket for
  hot module reloading. The browser only ever talks to the backend's port, so access control covers the UI too.

Vite is a separate process on purpose: changing the UI must never restart the process that holds the running Claude turns.
Vite reloads changed modules in the browser by itself. If it exits, the backend starts it again (with an
increasing delay while it keeps failing). Its output appears in the backend's output, prefixed with `[vite]`.
While Vite isn't accepting connections yet (eg. right after a restart of the backend, when the page reloads as soon
as the new backend answers), a request without a body waits up to 10 seconds for it. After that the browser gets a
"Waiting for the Vite dev server…" page that reloads itself every second until Vite is back. It must reload with
`location.reload()`, not `<meta http-equiv="refresh">`: our URLs end in a fragment (`#!/workspace/...`), and Chrome
treats a refresh to such a URL as a jump within the page, so it would never reload.

Hooivork's own slash commands that run in the browser come from `src/hooivork.yaml`: a Vite plugin
(`vite.commands.ts`) turns them into the module `virtual:hooivork-commands`, importing only their `client/…`
entrypoints (see [commands.md](commands.md)).

| File | Purpose |
|---|---|
| `main.tsx`, `App.tsx`, `app.css` | Entry point and the application: the workspaces, toolbar, layout, selection and dialogs |
| `conversations.ts` | What every view of conversations shares: the rows of the conversation list and its rows for drafts of new conversations, fetching them, following the backend's changes, reporting what you look at, the error bar |
| `components/ConversationList.tsx` | The list of conversations, its context menu and the buttons below it |
| `components/ConversationPane.tsx` | The selected conversation: the chat with the message box (`MessageBox`), its tabs: Chat, Changes (the changes of a selected git checkout: commits, changed files and diff) and Browser |
| `components/MessageBox.tsx` | The message box with its footer: its drafts, sending, the defaults for new conversations. A component of its own so that typing rerenders only the message box, not the chat and the diff above it |
| `components/CommandMenu.tsx` | The menu of slash commands above the message box (see "Slash commands" in conversations.md) |
| `components/FolderList.tsx` | The folders of the selected workspace, by path, in the changes section above a Claude conversation |
| `components/CommitList.tsx` | The commit list of a selected git checkout (unstaged and staged changes, then the commits since origin/main), between the folder list and the changed files |
| `components/ChangedFiles.tsx` | The changed files of the selected entry of a git checkout's commit list, below the commit list in the Changes tab |
| `components/AddFolder.tsx` | The folder picker with Add and Cancel, for a workspace's folders and the folder list's Add folder… |
| `components/FileDiff.tsx` | The diff of the selected changed file of the selected commit list entry, above a Claude conversation |
| `selectedfolders.ts` | The folder, commit list entry and changed file selected last in each workspace, remembered in this browser |
| `changeskey.ts` | When the changes in the Changes tab are fetched again: when the chat's turn changes, not for its first live state |
| `components/Layout.tsx` | Resizable panels |
| `api.ts` | Typed access to the API |
| `socket.ts` | The WebSocket, shared and reconnecting |
| `transport.ts` | How `api.ts` and `socket.ts` reach the backend: `fetch` and a WebSocket in the browser, replaceable by a host that embeds the UI elsewhere |
| `components/ChatPane.tsx`, `chat/chat.css` | A Claude conversation as a chat (inside `ConversationPane`) |
| `components/BlockerBar.tsx`, `components/BlockerDialog.tsx` | The blockers of the selected conversation above its message box, and a blocker's properties and the history of its checks |
| `components/TaskBar.tsx` | Claude's own task list in the selected conversation, above its message box: "Tasks 3/7", opened the list. Read-only (see "Claude's task list" in conversations.md) |
| `components/LeftForYouBar.tsx` | The steps Claude left for you in the selected conversation, above its message box: Done, Dismiss, and the earlier ones (see "Left for you" in conversations.md) |
| `chat/bottomup.ts` | Which entries of a chat are drawn: from the bottom up, more as you scroll up (see "Showing it" in conversations.md) |
| `chat/PageFrame.tsx` | A web page Claude embedded with `show_page`: the frame, its title bar, resizing and the page's messages (see "Web pages in the chat" in conversations.md) |
| `chat/fileviewer.ts`, `editor.ts` | The inline viewer of a file reference in the chat (plain DOM code), and opening a file in the editor (see ui.md) |
| `components/RestartRequestDialog.tsx`, `restart.ts` | The dialog for Claude's request to restart the backend, the `/restart` command, and what a restart would interrupt (see "Restarting the backend") |
| `components/McpSettings.tsx`, `mcp.ts` | The settings page with the MCP servers of a conversation, and the `/mcp` command that opens it (see "MCP servers" in [conversations.md](conversations.md)) |
| `components/UsageMeter.tsx`, `usage.ts` | The usage meter left of Send, and the usage report it shows (see usage.md) |
| `components/UpdateIndicator.tsx`, `updates.ts` | The update indicator in the toolbar and its popup, and the status it shows (see "The update indicator" in ui.md) |
| `components/ContextMeter.tsx` | The context meter left of the usage meter: the conversation's context and prompt cache (see conversations.md) |
| `components/CacheExpiredOverlay.tsx` | The overlay over the message box once the prompt cache expired (see conversations.md) |
| `components/Grid.tsx`, `ContextMenu.tsx` | The lists, on React Aria's `Table` (`react-aria-components`), and their context menus (see [ui.md](ui.md)) |
| `stablecallback.ts` | Callbacks that keep their identity from render to render, for the props of the lists (see below) |
| `components/WorkspaceDialog.tsx`, `ConversationDialog.tsx`, `Dialog.tsx` | The dialogs, on the browser's `<dialog>` |
| `links.ts` | Links to conversations in the chat: recognising them, and going there (see "Links to conversations" in ui.md) |
| `chatlog.ts` | Download log: saving a conversation's HTML log, replaceable by the VS Code host (see "The log in the workspace's folder" in conversations.md) |
| `storedstate.ts`, `legacystorage.ts` | What is remembered in this browser (`localStorage`), and moving what was remembered under the old name UniCoder |

The lists (`Grid`, and `ConversationList`, `FolderList`, `CommitList`, `ChangedFiles` around it) are
wrapped in `memo()`: they only render again when their props change. Selecting another conversation renders `App`
several times (the selection, then the folders, the chat's first live state), and rendering every list along with it
made switching slow. So whoever renders a list passes it stable props: callbacks from `useStableCallback`
(`stablecallback.ts`), and rows and columns kept with `useMemo`. A new function or array on every render quietly
undoes this.

The layout (the sizes of the columns, resizable with `react-resizable-panels`, whether the workspaces column is collapsed and whether it lists the conversations of all workspaces), the selected workspace, the conversation last selected in each workspace, and the column
widths and order of each list are remembered in the browser's `localStorage`. The selection is also in the URL's hash, which wins over what is remembered (see "Links to
conversations" in [ui.md](ui.md)).

### Installing as an app

Chrome (and other Chromium browsers) must offer to install Hooivork as an application: the install icon in the
address bar, or "Install Hooivork…" in the menu. Installed, it opens in a window of its own (`display:
standalone`: a title bar, no tabs or address bar) with the Hooivork icon, and shares the browser's cookies, so it
needs no separate login.

- The manifest and icons are in `public/` (`manifest.webmanifest`, `icon.svg` and PNGs of 192 and 512 pixels
  made from it). Vite serves them as they are and copies them into the build.
- Like every request, the manifest needs the access token cookie (see "Access control"). Browsers fetch a
  manifest without cookies unless its `<link>` says `crossorigin="use-credentials"`, so `index.html` must keep
  that, or the request gets a 401 and Chrome won't offer the install.
- There is no service worker: Chrome doesn't require one, and Hooivork is useless without its backend anyway.
- Chrome only offers the install on a secure origin. `127.0.0.1` and `localhost` count as one; another address
  over plain HTTP doesn't.

## The VS Code extension

`vscode-extension/` shows one workspace in a VS Code view, with the same UI code (`src/client/vscode/`). The
webview can't reach the backend itself, so the extension relays its API calls and WebSocket. See
[vscode-extension.md](vscode-extension.md).

## The command line

`hooivork` without a command (or with only options, eg. `--port 7799`) starts Hooivork, through the launcher. When
its first argument is a word instead of an option, it is a **command** instead: the launcher loads `cli.ts` and runs
that, without starting a backend. The arguments are parsed by `@webhare/cli`; a wrong command line (an unknown
command or option, a missing argument) prints the help and exits with 1. `--help` prints the help too.

A command talks to the backend that runs for the data folder (`$HOOIVORK_HOME`, or `~/.hooivork`), like the browser:
to the address in its `config.yml` (the loopback address when it listens on every address), with the access token
from its `token` file as the browser's cookie. So it goes through the same access control as everything else (see
"Access control" below), and only works for whoever can read the token. It imports nothing of the backend but
`config.ts`, so it starts quickly. A backend started with `--port` instead of a port in `config.yml` can't be found.
Errors go to stderr with exit code 1: Hooivork never ran with the data folder (no token), nothing answers (it isn't
running), the backend refuses the token, or the API call fails (its message).

### hooivork run

`hooivork run [--title <title>] [--draft] [--open] <macro> [text...]` runs a macro (see "Macros" in
[settings.md](settings.md)) through the API call `runMacro`:

- `<macro>`: the macro's name, case-insensitively.
- `[text...]`: the text for `{{text}}` in its prompt. Several words are joined with single spaces, so quoting is only
  needed to keep other spacing. `-` reads the text from stdin instead (without the newline that ends it), eg.
  `git diff | hooivork run review -`. No text: `{{text}}` becomes empty. A text for a macro without `{{text}}` is an
  error.
- `--title <title>`: the conversation's name (or the draft's title).
- `--draft`: only add the prompt as a draft for a new conversation, which you send yourself.
- `--open`: also open the conversation (or draft) in the default browser (`open` on macOS, `xdg-open` elsewhere),
  through the address with the access token, so it works in a browser that isn't logged in yet.

It prints the link to the conversation or draft (without the token) on stdout, and nothing else, so scripts can use
it.

## How the browser and the backend talk

**The API** is request/response: `POST /api/<name>` with the parameter as JSON body, answered with
`{ "result": ... }` or, with status 400, `{ "error": "..." }`. Every function in the object that `createAPI`
returns (`src/server/api.ts`) is a call. The client imports that object's type, so `api.listWorkspaces()` in the UI is
typed without any generated code. A request body may be up to about 77 MB (`maxBodySize` in `http.ts`), so a message can carry its
images (see "Images in a message" in [conversations.md](conversations.md)). Types that the browser and the backend
both use are in `src/shared/`: the WebSocket protocol, the limits for images (`images.ts`) and for other files in a message (`files.ts`), the usage report
(`usage.ts`), the update status (`updates.ts`), the format of links to conversations (`links.ts`) and the path and
file name of a conversation's log to download (`chatlog.ts`).

**The end of an MCP sign-in.** `GET /mcp-oauth/callback` is where an MCP server's provider sends the browser back to
after you signed in from the settings: `http.ts` hands the address to the sign-in waiting for it
(`mcpsignin.ts`) and answers with a short page saying how it went.

**Downloads.** The one request besides the API that returns data is `GET /conversation-log/<workspace id>/<conversation
id>`: a conversation's HTML log as a file (`Content-Disposition: attachment`), see "The log in the workspace's folder" in
[conversations.md](conversations.md). It passes the same access control as the API (`http.ts` checks it before any
route). It isn't an API call because its answer is a file, not JSON. It doesn't go through the transport: the
browser fetches it itself, and the VS Code view asks the extension to fetch and save it.

**The WebSocket** (`/ws`) carries what changes by itself. The messages are defined in `src/shared/protocol.ts`:

| Message | Direction | Meaning |
|---|---|---|
| `changed` | to browser | Workspaces, conversations or their statuses changed: fetch the lists again |
| `settings` | to browser | The global settings changed (also in another browser), with the new settings |
| `usage` | to browser | Claude's plan usage limits were fetched again, with the new report (see usage.md) |
| `updates` | to browser | The update status of Hooivork's own checkout changed, with the new status (see "The update indicator" in ui.md) |
| `notify` | to browser | A conversation wants attention: the browser may show a desktop notification (see notifications.md) |
| `chat.watch` | to backend | Push the live state of this conversation |
| `view` | to backend | The conversation the user has selected, and whether the browser tab is visible (sent again when either changes). Showing it in a visible tab marks it read |
| `chat.live` | to browser | Running, the streaming text, the current tool, the questions and permission requests waiting for the user, `transcriptVersion` and the suggested next prompt |

**The transport.** The UI makes API calls and opens the WebSocket only through `src/client/transport.ts`. In the
browser that is `fetch` and a `WebSocket` to the page's own origin, carrying the access token cookie. A host that
embeds the UI somewhere whose origin isn't the backend's (eg. a VS Code webview, which `auth.ts` would rightly
refuse) installs its own transport with `setTransport()` before the first call, and relays the requests to the
backend itself. That way such a host needs no exception in the access control. "Before the first call" means: in a
module that the entry point imports first and that itself imports nothing that talks to the backend, because
`socket.ts` connects as soon as it is loaded and ES modules run their imports first (`src/client/vscode/transport.ts`;
a test checks its imports). Installed too late, the socket tries the page's own origin and never connects.

What a connection watches is kept per connection in the backend. The UI's socket reconnects by itself, and
whoever watches something sends that again when it does. The UI never polls.

## Access control

Whoever can reach Hooivork gets a shell as the user who runs it. So:

- It listens on `127.0.0.1` (`host` in `config.yml`), and on the extra addresses you add on the Remote access page
  of the settings (see "Remote access" in [settings.md](settings.md)). Those are plain http too: only for trusted
  networks.
- Every request, API call and WebSocket needs the access token. It is created on first start and kept in
  `~/.hooivork/token` (mode 600). The URL printed at startup carries it (`/?token=...`); opening that stores it in
  an `HttpOnly`, `SameSite=Strict` cookie (`hooivork_token_<port>`: browsers don't separate cookies by port, so
  every instance needs its own name) and redirects to `/`.
- **One exception, without anything in it:** opening a page without a valid cookie. When another site or app opens
  Hooivork (a link, or the provider of an MCP server you signed in to, which sends the browser to
  `/mcp-oauth/callback`), the browser leaves the `SameSite=Strict` cookies out, also those of a paired device. Safari
  on a phone appears to go on doing that when such a tab is refreshed, so a device that is still paired looked logged
  out. So that request gets a fixed page that only loads the same address again, with `hooivork_reload=1` added:
  started from Hooivork's own page, that is a same-site request, which has the cookie and passes the access control
  like any other.
  - With the cookie, the callback's address is handed to the sign-in (see "MCP servers" in
    [conversations.md](conversations.md)); any other page redirects to the address without `hooivork_reload`. The
    hash (which workspace and conversation) survives both steps.
  - Without the cookie again (`hooivork_reload` present), it is a 401, so it never loops.
  - Only for a `GET` that asks for a page (`Accept` has `text/html`) or the callback. API calls, the WebSocket and
    what a page loads get their 401 right away.
  - The page contains nothing of the request and has `Referrer-Policy: no-referrer`. The `Host` and `Origin` checks
    below come first, as for every request.
- The `Host` header must be an address Hooivork listens on (the main one or an extra listener's, compared without
  regard to case), and an `Origin` header, if present, must be too. That
  keeps pages of other sites from reaching it through your browser (DNS rebinding, cross-site requests).
- Nothing may frame Hooivork: every response, also a refusal, has `Content-Security-Policy: frame-ancestors 'none'`
  and `X-Frame-Options: DENY`. That stops clickjacking, and a page shown with `show_page` (which gets
  `allow-same-origin`) can never be Hooivork itself, also not by redirecting there (see "Web pages in the chat" in
  [conversations.md](conversations.md)).

There are no users or roles: it is a tool for one person on their own machine.

### Paired devices

Another device of yours (eg. a phone) gets access by **pairing**, not with the access token: the token never has to
leave this computer, and each device's access can be taken away on its own. A browser that has the access token is
called **local** here, the other one a **paired device**.

Pairing goes like this:

1. A local browser asks for a **pairing code** (`startPairing`), to show in a QR code as the fragment of the address
   of the pairing page: `http://<address>/pair#<code>`. A browser doesn't send a fragment, so the code ends up in no
   log on the way. The code is random (128 bits), works once, and for 2 minutes. Asking for a new code, or
   `cancelPairing`, makes the old one stop working.
2. The device opens the pairing page, which takes the code out of the address bar and hands it in
   (`POST /pair/redeem`). That uses the code up and makes a **pairing request** with a random **number of three
   digits**, unlike that of any other pending request. The backend makes the number, so a device can't choose it. The
   device shows it.
3. Every local browser shows a dialog with the same number, what the device says it is (from its `User-Agent`, eg.
   "iPhone (Safari)") and the address it connects from, with **Allow** and **Deny**. Allow it only when the numbers
   are the same: someone else who got hold of the QR code gets a request of their own, while your device gets
   "this code isn't valid anymore" and no number. Closing the dialog denies; Deny has the focus, so a key pressed as
   the dialog appears doesn't allow. A request that isn't answered within 2 minutes is gone.
4. The device waits for the answer (`POST /pair/wait`, with the secret it got in step 2; the backend keeps each
   question waiting for up to 25 seconds). After Allow, the answer sets its **session cookie** and the page loads
   Hooivork. The device is only stored at that moment, and only once.

What must hold:

- `GET /pair`, `POST /pair/redeem` and `POST /pair/wait` are the only things served without a session, next to the
  empty page that loads itself again (see "Access control" above). The `Host` and `Origin` checks come first, as for every request. The page has
  nothing of Hooivork in it; the two calls accept a body of at most 1 KB.
- More than 10 wrong pairing codes within a minute: every code is refused for the rest of that minute.
- A device's session is a random secret of its own in the cookie `hooivork_device_<port>` (`HttpOnly`,
  `SameSite=Strict`). `~/.hooivork/devices.yml` (mode 600) keeps only a SHA-256 hash of it, with the device's name,
  when it was paired, and when and from which address it was last seen.
- A session ends when the device is **revoked** (`revokeDevice`, one device or all of them), or when it wasn't used
  for 90 days. Revoking also cuts the device's WebSocket off; every later request is a 401.
- A paired device has full access (a shell as you), **except letting other devices in**: asking for a pairing code,
  seeing the pairing requests and answering them is for local browsers only (`localOnlyCalls` in `api.ts`; a 403 for
  a paired device), and the pairing requests are pushed to local browsers only. So a pairing can't be approved from
  afar.
- The access token works as before on every address. It is never part of pairing.

The code is in `src/server/devices.ts`, the routes in `http.ts`, the dialog in
`src/client/components/PairingRequestDialog.tsx`. The QR code and the list of paired devices are on the Remote
access page of the settings, see "Remote access" in [settings.md](settings.md).
