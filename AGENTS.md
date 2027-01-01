# Hooivork

A standalone web application for managing workspaces (pieces of coding work, each with its own folders) and the
Claude Code conversations working on them. One Node process (the backend) runs the Claude Agent SDK and hosts a React UI.

Read `doc/architecture.md` before changing how the parts talk to each other. The other documents in `doc/` are
listed in `doc/README.md`. Keep them up to date in the same change as the code they describe.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Start the backend with the UI served by a Vite dev server (hot reloading) |
| `npm run build` | Build the UI into `dist/client` and compile the backend into `dist/server` (for the npm package) |
| `npm run build:vscode` | Build the VS Code extension into `vscode-extension/` (see `doc/vscode-extension.md`) |
| `npm run build:vsix` | Also package it into `dist/vscode/hooivork-vscode.vsix` (part of `npm run build`) |
| `npm start` | Start the backend serving the built UI |
| `npm run electron` | Build and start the Electron app (`cd electron && npm install` once first, see `doc/electron.md`) |
| `npm run install:app` | Build the packaged app and replace `/Applications/Hooivork.app` with it. **Quits the running Hooivork** (see `doc/electron.md`) |
| `npm run check` | Type-check everything (`tsc --noEmit`, also for `vscode-extension/`) |
| `npm test` | Run the tests in `test/` (`node --test`) |
| `npm run test:live` | Run the live tests in `test/live/` with the real Claude (costs a little, see `doc/development.md`) |

Run `npm run check` and `npm test` before you call a change done. There is no linter yet. When you change how
conversations run (`conversations.ts`, `toolrequests.ts`), add a test with the fake Claude (`test/fakeclaude.ts`),
and also run `npm run test:live`.

## Layout

| Path | Contents |
|---|---|
| `src/server/` | The backend. Entry point `main.ts`, started (and restarted) by `launcher.ts` |
| `src/client/` | The React UI. Entry point `main.tsx`, loaded by `index.html` |
| `public/` | Static files served as they are: the app manifest and icons |
| `src/shared/` | Types used by both: the WebSocket protocol, the limits for images |
| `src/client/vscode/` | The UI in the VS Code extension's webview. Entry point `main.tsx` |
| `vscode-extension/` | The VS Code extension that hosts it and relays to the backend |
| `electron/` | The Electron app: starts the backend and shows the conversations' browsers as native views |
| `src/plugins/<name>/` | Optional plugins, eg. `webhare` |
| `src/claude-plugin/` | Hooivork's own Claude Code plugin, loaded into every conversation: the skill `hooivork:about` |
| `test/` | Tests |
| `doc/` | Documentation |

## Rules

- **When you add or change a feature, update its requirements in `doc/` in the same change.** Describe what the
  feature must do and how it should behave, not just how it is built, so the documentation stays the reference
  for the intended behaviour. If no document covers the feature yet, add it to the most fitting one (or a new
  one, listed in `doc/README.md`).
- **Keep the skill `hooivork:about` up to date.** `src/claude-plugin/skills/about/SKILL.md` tells Claude in a
  conversation that it runs in Hooivork and what Hooivork offers it and the user; Claude reads it when asked what it
  can do. When you add, change or remove a feature that Claude or the user would want to know about (a tool for
  Claude, a slash command, something the user can do in the chat or with workspaces), update that skill in the same
  change. See "Hooivork's skill" in `doc/conversations.md`.
- **Each feature goes into a commit of its own.** Don't mix changes for different features (or a feature and
  an unrelated fix) in one commit. Before you start, and before you commit, look at `git status` and `git diff`:
  if the working tree has uncommitted changes that belong to a different feature than the one you're working on,
  warn the user about them and ask how to handle them (eg. commit them separately first), rather than silently
  building on them or committing them along with your own change.
- **Restarting the backend cuts off running Claude turns.** Never restart a backend that
  someone is using to try out a change. To test backend changes, start a second one with its own data folder and
  port: `HOOIVORK_HOME=<some temporary folder> node src/server/main.ts --dev --bypass-lock --port 7799`
  (`--bypass-lock` lets its Vite start next to the one of the backend that is already running). UI changes need no
  restart at all, Vite hot-reloads them.
- **Never test against `~/.hooivork`.** It holds the user's real workspaces and conversation logs. Use `HOOIVORK_HOME`.
- The backend runs TypeScript directly in Node, without a build step. So in `src/server`, `src/shared`,
  `src/plugins`: only type syntax that can be erased (no `enum`, no parameter properties, no
  namespaces), and imports with the `.ts` extension. `tsconfig.json` enforces this (`erasableSyntaxOnly`).
- The core must not know about WebHare (or any other specific environment). That belongs in a plugin, see
  `doc/plugins.md`. `src/server` never imports from `src/plugins`, except for the list of available plugins in
  `plugins.ts`.
- The VS Code extension (`vscode-extension/src/`) relays to the backend as the browser would. It must not add a
  way around `auth.ts` either: it sends the access token like the browser's cookie.
- The client imports from `src/server` only as `import type` (for the API's types). Server code must never end up
  in the browser bundle.
- Everything that reaches the backend is a shell as the user. Don't weaken `auth.ts`, don't add a request path
  that skips it, and validate ids that become file paths (`config.ts`).
- New API calls go into `src/server/api.ts`; the client gets them typed automatically. Things the backend has to
  push go over the WebSocket: add the message to `src/shared/protocol.ts`.
- Everything calls them **workspaces**: the UI, the names on disk (`workspaces.yml`, `workspaces/<workspace id>/`),
  the API and the code (`Workspace`, `workspaceId`). Don't use "task" for them, not even in new code: older versions
  did, which is why a few migrations (old files, localStorage keys) still mention tasks. "Task" in the code is only
  Claude Code's own (background tasks, the Task tool).
- **Be careful with text wrapping in popups.** A popup inherits `white-space: nowrap` and other text styles from what
  it's rendered in, which has broken the usage popup. When you change the CSS of a popup or of anything that contains
  one, follow "Popups inherit text styles" in `doc/development.md` and check the open popups in a browser.
- Write "WebHare" with a capital W and H.
