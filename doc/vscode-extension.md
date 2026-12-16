# The VS Code extension

`vscode-extension/` is a VS Code extension that shows one Hooivork workspace inside VS Code: its conversations,
its todo list and the selected conversation with the message box. It is another front end for the same backend
as the browser, not a second Hooivork: what you do in one shows up in the other right away, and opening a
conversation in either marks it read.

It is separate from the VS Code *plugin* (`src/plugins/vscode/`, see [plugins.md](plugins.md)), which adds "Open
in VS Code" to Hooivork's context menu. They work well together: a window opened by the plugin is recognised by the
extension.

## What it shows

- A **Hooivork** view container in the activity bar with one view, **Workspace**. Like any view it can be dragged
  to the secondary side bar or the panel.
- The view shows one workspace: the toolbar (the workspace's title, **New conversation**, **Workspace…** to show
  another one), the conversation list with its drafts for new conversations, the todo list, and the selected conversation (a chat) with
  the message box and its footer. These behave as in the browser (see
  [ui.md](ui.md)), with the same code.
- Left out, because they belong to the browser or to VS Code itself: the workspaces column and everything that
  manages workspaces (new, properties, delete, move a conversation to another one), the settings dialog, desktop notifications through the browser and the waiting count in the tab's title.
- Narrower than 700 pixels (a side bar) the conversations, the todo list and the conversation are stacked, and the
  buttons below the conversation list are left out: their actions are in its context menu. Wider (the panel, or a
  wide side bar) they are side by side, as in the browser.
- The view keeps running while it is hidden (`retainContextWhenHidden`), so a chat streaming in the background is
  up to date when you come back.

## Which workspace

The view looks for the workspace of the window, in this order:

1. The workspace chosen for this window with **Workspace…** (or the command **Hooivork: Choose Workspace…**),
   kept in the window's VS Code workspace state, as long as it still exists.
2. The workspace whose `.code-workspace` file is open: the plugin writes them in
   `<data folder>/workspaces/<workspace id>/vscode/`, so a window opened with "Open in VS Code" is recognised.
3. The workspace whose folders are exactly the window's folders; else the one whose primary folder is one of the
   window's. Only when exactly one fits.

While it looks (and finds the backend), the view says "Looking for Hooivork…". If no workspace fits, it says so and offers **Choose a workspace…**: a list of all workspaces, those that fit the window's
folders first. **Hooivork: Reload** (also the ↻ in the view's title bar) finds the backend and the workspace again.

## How it reaches the backend

The webview's page has an origin of its own (`vscode-webview://…`), which the backend's access control rightly
refuses (see "Access control" in [architecture.md](architecture.md)). So the webview doesn't talk to the backend
itself: its transport (`src/client/vscode/transport.ts`, see "The transport" in architecture.md) sends every API call
and WebSocket message to the extension with `postMessage`, and the extension, running in Node, relays them
(`vscode-extension/src/backend.ts`). The messages are defined in `src/shared/webview.ts`.

- The view takes a `message` event for one of the extension's only if it comes from the extension (`isFromExtension`):
  with the page's own origin (VS Code's webview host, which passes the extension's messages on, has it), and not from
  the page itself or a frame in it. Its parent window can't be checked: VS Code sets `window.parent` of the page to
  the page itself. Other windows can post to the page too, eg. a page framed in the chat, which always has another
  origin. Taken for the extension's, such a message could pass off a fake answer of the backend, with HTML that the
  chat inserts as is. Messages from anywhere else are ignored.

- The extension finds the backend through Hooivork's data folder: the setting `hooivork.home`, else
  `$HOOIVORK_HOME`, else `~/.hooivork`. It takes the port from `config.yml` (default 7775) and sends the access
  token from `token` as the cookie the browser would have. A backend started with `--port` on another port than
  `config.yml` says can't be found this way.
- Its requests go to the backend's own address without an `Origin`, so they pass the same checks as the browser's,
  with no exception in `auth.ts`.
- Every relayed API call ends: the extension gives up on a backend that hasn't answered after 2 minutes, and the
  view stops waiting for a result that never arrives from the extension after 2.5 minutes (eg. lost while the view
  was moved). Either one ends the call with an error, as a failed request does in the browser.
- The extension declares `extensionKind: ["ui"]`: it always runs on the machine with VS Code's window, where
  Hooivork runs, also when the window is connected to a remote machine (SSH, a container, WSL).
- When the backend can't be reached the view says so; after starting Hooivork, use **Hooivork: Reload**. When the
  backend restarts, the view reconnects by itself.

## Theme

The view follows VS Code's colour theme, light, dark or high contrast: `src/client/vscode/vscode.css`, loaded after
`app.css` only in the webview, replaces the colours of `app.css` and `chat.css` by VS Code's theme variables
(`--vscode-*`), and its font by the editor UI's. Colours it doesn't map (eg. the status colours and the usage
meter) are light or dark by the kind of VS Code theme, not by the OS: `vscode.css` sets `color-scheme` from the
theme class VS Code puts on the body, which the `light-dark()` colours of `app.css` follow.

## File references

Clicking a file reference in the chat (see "File references in the chat" in [ui.md](ui.md)) opens the file in
VS Code at its line, instead of the inline viewer: the webview sends `openFile` (`src/shared/webview.ts`) with the
absolute path and line, and the extension opens it with `showTextDocument` as a preview. It only accepts an absolute
file path, which it turns into a `file:` URI itself: never a URI from the webview, which could be a `command:` or
another scheme that does more than show a file. The link's context menu still offers **View here** for the inline
viewer, and the other items as in the browser.

## Download log

A webview can't download files, so **Download log** in a conversation's context menu (see "The log in the workspace's
folder" in [conversations.md](conversations.md)) goes through the extension: the webview sends `saveChatLog` with
the workspace and conversation ids, and the extension fetches the log from the backend itself
(`fetchChatLog` in `backend.ts`, by the ids alone, which it checks: never a URL from the webview), with the access
token as the cookie, like its relayed API calls. It then asks where to save it with VS Code's save dialog, in
`~/Downloads` (if it exists, else your home folder) under the name the backend suggests, and answers with
`chatLogSaved`. When there is no log yet, or the backend can't be reached, the view's error bar says so; cancelling
the dialog does nothing.

## Confirmations

What asks for confirmation in the browser (discarding a draft for a new conversation that has a message or files,
removing a conversation, deleting a todo) asks for it in the view too, as a modal VS Code dialog. A
webview can't show `confirm()` itself: its sandbox has no modals, so `confirm()` returns false without asking, and
the action could never be done. The UI asks through `askConfirm` (`src/client/confirm.ts`); in the view that sends
`confirm` to the extension, which asks with `showWarningMessage` (modal, the first line as the question, the rest
as details, and a button named after the action) and answers with `confirmed`.

## Links to conversations

The view has no address bar, so it doesn't keep a hash (see "Links to conversations" in [ui.md](ui.md)). A link
in its chat to a conversation or workspace of the backend (the extension passes the backend's origin to the
webview, as `origin` in its setup) is handled by the view, after the backend has checked where it leads:

- To a conversation of the view's own workspace (or the workspace itself): it is selected in the view, an
  archived one read-only.
- To another workspace: it opens in the browser. The webview sends `openInBrowser` with the workspace and
  conversation ids, and the extension makes the URL itself, from the ids alone (never a URL from the webview):
  the backend's address with the access token, like the URL printed at startup, so the browser is logged in on
  the way, and the hash (`browserUrl` in `backend.ts`). It opens it with `vscode.env.openExternal`. Like that URL,
  it ends up in the browser's history.
- What no longer exists shows in the error bar, as in the browser.

## Notifications

When a conversation of the view's workspace wants you (the backend's `notify`, see
[notifications.md](notifications.md)), the extension lets you know, unless you're looking at the view: it is
visible and the window has the focus. They must not pile up, as VS Code's notification popups do (the extension
can't close those, and VS Code only hides them by itself while the window has the focus):

- The view gets a badge (on the Hooivork icon in the activity bar) with the number of conversations that wanted
  you since you last looked at the view. It goes away when you look at it.
- The notification's text shows in the status bar, with a bell. A new one replaces it, and it hides after 15
  seconds, or when you look at the view. Clicking it (or **Hooivork: Show the Latest Notification**) brings up the
  view and selects the conversation.
- With the setting `hooivork.notificationStyle` set to `popup` it is a VS Code notification popup instead, with
  **Show**, which brings up the view and selects the conversation.

The setting `hooivork.notifications` (on by default) turns them all off. They don't depend on the browser's
notification setting.

## Installing it

It isn't published anywhere: it is only useful next to a Hooivork backend, so it comes with Hooivork. `npm run
build` packages it with `@vscode/vsce` into `dist/vscode/hooivork-vscode.vsix`, which is in the npm package, and
the VS Code plugin's **Open in VS Code** installs it into VS Code when VS Code doesn't have this version yet (see
"The VS Code plugin" in [plugins.md](plugins.md); it can be turned off there). By hand:
`code --install-extension dist/vscode/hooivork-vscode.vsix`.

The extension always has Hooivork's own version: `npm version` runs `scripts/syncversion.ts`, which writes it into
`vscode-extension/package.json`, and a test checks they're the same. So a new Hooivork brings a new extension, and
the next Open in VS Code installs it. The view also notices by itself, see below.

## Keeping it up to date

The view tells you when the extension doesn't match the backend, and updates it on request. This works without the
VS Code plugin, also in a window that wasn't opened with Open in VS Code, and also in a checkout, where the version
doesn't change between releases.

- **Every build has a stamp.** `npm run build:vscode` writes `vscode-extension/dist/build.json`
  (`scripts/stampvscode.ts`): Hooivork's version, a **build id** and the **webview protocol**. The build id is a hash
  of the extension's sources (`src/client/`, `src/shared/`, `vscode-extension/src/`, `vscode-extension/package.json`
  and `vite.vscode.config.ts`, see `extensionBuildId` in `src/server/vscodeextension.ts`), so every change to them
  gives another one, also without a new version. `build:vsix` copies the stamp next to the `.vsix`
  (`dist/vscode/build.json`).
- **The backend says which build goes with it** (`getExtensionInfo`): in a checkout the build id of its sources as
  they are now, in the npm package the stamp of its `.vsix`.
- **The extension compares** its own stamp with that when the view loads (also after **Hooivork: Reload**) and
  every time its WebSocket (re)connects, eg. after the backend restarted with a new version. When they differ the
  view shows a bar below the toolbar with both versions:
  - **Out of date** (an older version, or the same version with another build id): with **Update**.
  - **Newer than Hooivork** (the backend wasn't restarted after an update, or is another installation): it says to
    restart or update Hooivork. Updating the extension wouldn't help, so there is no Update.
  - Without a build id on either side (eg. an extension in development that wasn't bundled by `build:vscode`) only
    the version and the protocol are compared.
- **Update** asks the backend for its `.vsix` (`prepareExtension`). In a checkout the backend first builds it
  (`npm run build:vsix`) when it is missing or its stamp isn't the build of the sources, which can take a minute;
  the view shows a progress notification meanwhile. The extension installs it with VS Code's own
  `workbench.extensions.installExtension`, so this needs neither the plugin nor VS Code's command line tool, and then
  offers **Reload Window**: VS Code keeps running the old code until the window is reloaded. It only installs a
  `.vsix` by an absolute path that the backend gave, never one from the webview. Other windows that show Hooivork
  keep their bar until they are reloaded too.
- **The webview protocol** (`webviewProtocol` in `src/shared/webview.ts`) is the version of what the extension
  expects of the backend's API and WebSocket messages. Raise it when a change to the backend breaks an extension
  built before it, eg. an API call the view uses is removed or takes other parameters. Changes that don't break it
  need no new number: the build id already marks the extension as out of date. When the protocols differ, the view
  doesn't show the workspace at all, only the bar (with Update when the extension is the older one), since the UI
  could fail in odd ways against an API it doesn't know.

## Building and trying it

```sh
npm run build:vscode
```

builds the webview's UI with `vite.vscode.config.ts` into `vscode-extension/media/` (`webview.js`, `webview.css`)
and bundles the extension with esbuild into `vscode-extension/dist/extension.cjs`. Neither is committed. `npm run
build:vsix` does that and packages the result into `dist/vscode/hooivork-vscode.vsix`.

The webview's UI doesn't hot-reload like the browser's: VS Code runs the installed copy. After a change to the UI
(also in shared components like the chat), the view says it is out of date the next time it loads or reconnects (or
use **Hooivork: Reload**): **Update** builds the extension from the checkout and installs it, then reload the window.
**Reinstall the extension in VS Code** on the plugin's settings page does the same with VS Code's command line tool
(see "The VS Code plugin" in [plugins.md](plugins.md)). Open in VS Code doesn't, as the version stays the same.

To try it, open `vscode-extension/` as an extension in development: `code --extensionDevelopmentPath=$PWD/vscode-extension`,
or F5 with a launch configuration of type `extensionHost`. To keep it away from your real Hooivork, start a second
backend (see [development.md](development.md)), put its port in that data folder's `config.yml`, and set
`hooivork.home` to that folder.

The parts that don't need VS Code (finding the backend, relaying past the real `auth.ts`, finding the workspace)
are tested in `test/vscodeextension.test.ts`.

