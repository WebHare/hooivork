# The Electron app

Hooivork can also run as an app of its own, in Electron. It is the same backend and the same UI; the difference is
the conversations' browsers (see [browser.md](browser.md)): in the Electron app each is a **native view** of the
page, over the conversation's Browser tab, instead of a screencast of a headless Chrome. You scroll, type, select
text and use input methods in it as in any browser window, and Claude drives that same page with the same tools.
Browsers that show Hooivork at the same time (another computer through a listener, a second window) keep getting a
screencast of it.

It runs from the sources (`npm run electron`), or as a packaged macOS app: signed with WebHare's Developer ID,
notarized, and updated from the GitHub releases (see "Packaging" below).

## Running it

Once, to install Electron (it has its own `package.json` in `electron/`, so `npm install` in the root doesn't download
it):

```sh
cd electron && npm install
```

Then, from the root:

```sh
npm run electron                       # like npm start: the built UI (npm run build first)
npm run electron -- --dev              # like npm run dev: the UI from Vite, with hot reloading
npm run electron -- --port 7799        # other options go to the backend, as with npm start
```

`npm run electron` builds the app (`npm run build:electron`: `electron/src/main.ts`, `preload.ts` and `updates.ts`
with electron-updater into `electron/dist/` with esbuild) and starts it. npm 11 may skip Electron's install script,
which downloads Electron itself: then run `node electron/node_modules/electron/install.js` once. The backend runs with the Node on your `PATH` (24 or newer), or the one in
`HOOIVORK_NODE`. `HOOIVORK_BACKEND` starts another backend script instead of `src/server/main.ts` (eg.
`dist/server/main.js`, or a test's). Closing the window stops the backend, and the backend stopping closes the app. When the backend stops with an error (eg. it
can't start because its port is in use, often by a Hooivork started with `npm start` or `npm run dev`), the app first
shows a dialog with the reason and the backend's last lines on stderr: a packaged app has no terminal to show them. The
backend's stderr still also goes to the app's own stderr.

## What it does

- **It takes the launcher's place.** It starts the backend as its child process with an IPC channel, as
  `launcher.ts` does (see "Restarting the backend" in [architecture.md](architecture.md)): the backend's `restart`
  works the same, and when it starts again the window loads the page again. It reads the address to open, with the
  access token, from the backend's `Open:` line, so the window is signed in like a browser opened with that link.
- **One window, only Hooivork in it.** Links to other sites, and links that open a new window (also of Hooivork
  itself, whose Browser tab then gets the screencast), open in your browser. The page gets
  `window.hooivorkElectron` from a preload (`electron/src/preload.ts`) and nothing else of Electron or Node: it runs
  sandboxed with context isolation, like in a browser.
- **The conversations' browsers are views in that window.** The backend runs with `HOOIVORK_ELECTRON=1` and asks the
  app for a conversation's browser when it opens one. The app adds a `WebContentsView` for it, with:
  - a session of its own, with its cookies and storage in the conversation's folder (`<conversation id>.browser/electron/`),
    as the headless Chrome keeps its profile there: logins stay per conversation and survive closing it;
  - the page sandboxed, without Node, preload or access to Hooivork;
  - only `http:`, `https:` and `about:blank` pages: other navigations are stopped;
  - permissions (notifications, camera, microphone, location, ...) refused, except writing to the clipboard and full
    screen;
  - a link to a new window, or a popup, opening in the page itself (one page per conversation, as in the backend).
- **The dock icon shows the waiting count**: the number of conversations that wait for you, as the favicon does in a
  browser (see doc/ui.md). The page passes it with `hooivorkElectron.setBadgeCount(count)`, the app sets it with
  `app.setBadgeCount`. On macOS that only works when Hooivork may show notifications (System Settings >
  Notifications > Hooivork, with Badges on): without that permission macOS silently shows no badge, and there is no
  way around it (`app.dock.setBadge` needs it too). See [faq.md](faq.md).
- **The Browser tab places the view.** While the tab is shown, `BrowserPane` tells the app where its screen is
  (`hooivorkElectron.showBrowser(convId, rect)`) whenever the layout changes, and the app puts the view there. When
  the tab is hidden (the Chat tab, another conversation), or while a dialog or popup of Hooivork's own is open, which
  the view would cover, it asks to hide it. A hidden view stays in the window, off-screen: a view removed from the
  window stops rendering, and then the screencast and Claude's screenshots would stop too (found in the spike in
  `spikes/electron-webview`, pull request #57). Off-screen, it has the size the Browser tabs in browsers ask for,
  emulated (Chromium doesn't resize a view that is off-screen).
- **The page's dialogs** (`alert`, `confirm`) show in the Browser tab's dialog bar and Claude sees them, as in the
  backend's Chrome; Electron's own message box for them is left out, because it wouldn't close when the dialog is
  answered elsewhere.

## How Claude drives a view

```
Claude ─ browser_ tools ─▶ backend: ConversationBrowser (browser.ts) ── Playwright, connectOverCDP(transport) ──┐
                                                                                                                 │ CDP messages over
                                                                                                                 ▼ the IPC channel
                                Electron app: CdpBrowserProxy (cdpproxy.ts) ──▶ webContents.debugger ──▶ the view
```

- The backend uses the same Playwright code as for its own Chrome. `electronbrowser.ts` connects Playwright to the
  view with `chromium.connectOverCDP(transport)`, where the transport sends Playwright's CDP messages over the IPC
  channel (`browser.cdp`, see `src/shared/electron.ts`).
- Electron gives CDP access to a page (`webContents.debugger`), not to a browser, and Playwright expects a browser.
  `CdpBrowserProxy` (`electron/src/cdpproxy.ts`) makes one view look like a browser with one page: it answers the
  browser-level commands Playwright sends itself (`Browser.getVersion`, `Target.setAutoAttach`,
  `Target.attachToTarget`, `Target.attachToBrowserTarget`, `Target.getTargetInfo`, ...), and passes everything sent
  to the page's sessions on to the debugger. Frames in other processes and workers keep the debugger's own sessions.
  Creating pages or browser contexts isn't supported. This is the same approach as VS Code's integrated browser
  (`src/vs/platform/browserView/common/cdp/proxy.ts` in microsoft/vscode).
- The view loads `about:blank` before the debugger attaches: CDP commands sent to a view that never loaded anything
  hang.
- Sizing and closing are the only things that differ from the headless Chrome (`BrowserHost` in `browser.ts`): the
  size a browser's Browser tab asks for goes to the app (`browser.resize`), which applies it while the view is
  hidden; closing goes to the app (`browser.close`), which removes the view.

The messages on the channel (`src/shared/electron.ts`):

| From | Message | |
|---|---|---|
| Backend | `browser.open { convId, dir }` | Create the conversation's view, with its profile in `dir` |
| Backend | `browser.cdp { convId, message }` | A CDP message from Playwright for the view |
| Backend | `browser.resize { convId, width, height }` | The size the Browser tabs in browsers ask for |
| Backend | `browser.close { convId }` | Remove the view |
| Backend | `{ type: "restart" }` | As to the launcher |
| App | `browser.opened { convId, error? }` | The view is ready (or why not) |
| App | `browser.cdp { convId, message }` | A CDP answer or event from the view, for Playwright |
| App | `browser.closed { convId }` | The view is gone (eg. its renderer crashed) |
| App | `browser.shown { convId, shown }` | The view is shown in the window, or not any more: while shown it doesn't close by itself |

## Testing

- `test/electroncdp.test.ts` tests `CdpBrowserProxy` without Electron: Playwright drives a real Chrome page through
  it, with a stand-in for `webContents.debugger` (a flattened CDP session on that page). It checks navigating, the
  snapshot with refs, a dialog, a click in a frame of another site (its own process and session), a CDP session of
  its own with a screencast, a screenshot, that a second page is refused, and closing.
- The app itself was tried by hand under Xvfb (on Linux, as root with `--no-sandbox`): Claude's tools on a native
  view, the screencast and screenshots while it is shown and hidden, its size in both, and in the real UI the view
  over the Browser tab, real clicks and typing in it, the dialog bar, the Chat tab, Hooivork's own dialogs and closing the browser with the tab's ×.

## Packaging

The packaged app is `Hooivork.app`, for Apple silicon and Intel separately (`Hooivork-<version>-<arch>.dmg`, and a
`.zip` of it for updates). In it:

- `Contents/Resources/app.asar`: the Electron app itself (`electron/dist`).
- `Contents/Resources/hooivork`: what it runs, the npm package (`dist/`, as `npm pack` makes it) with its production
  dependencies for that architecture, including the Claude Code executable of the Agent SDK. Not in the asar
  archive: Node and Claude Code run from it as ordinary files.

What differs from running it from the sources (`app.isPackaged` in `electron/src/main.ts`):

- **Electron's own Node runs the backend**: `dist/server/main.js`, started with the app's executable and
  `ELECTRON_RUN_AS_NODE=1`, so there's no Node to install (Electron 45 has Node 24). The backend removes that
  variable from its environment straight away, or Claude, its tools and the editors the plugins open would get it
  too, and every Electron app they start (eg. VS Code's `code`) would run as Node.
- **The PATH of the login shell**: an app started from the Finder or the Dock gets launchd's bare PATH, without
  Homebrew, nvm and the like, and Claude's Bash tool, git and MCP servers started with `npx` wouldn't be found. The
  app asks `$SHELL -ilc` for its PATH once, and gives that to the backend.
- **One app at a time** (`requestSingleInstanceLock`): a second would start a second backend for the same data
  folder. Opening it again brings the window to the front.
- **Updates** (`electron/src/updates.ts`): electron-updater looks in the GitHub releases at startup and every 4
  hours, downloads a newer version in the background, shows a notification, and installs it when the app quits.
- The data folder is the same (`~/.hooivork`, or `$HOOIVORK_HOME`), so the app and `npm start` share their
  workspaces, but not at the same time. The update indicator doesn't show: the app isn't a git checkout.

### Building it

```sh
npm run dist:app        # unsigned, Apple silicon only: electron/release/Hooivork-<version>-arm64.dmg
```

That runs `npm run build` and `npm run build:electron`, then `scripts/stage-app.sh`, which puts the npm package
with its dependencies for each architecture in `electron/build/hooivork-<arch>` (`npm ci --os=darwin --cpu=<arch>`
picks the native packages for it, also when building on another architecture), then electron-builder
(`electron/electron-builder.yml`). Its `afterPack` hook (`electron/afterpack.cjs`) copies the staged package into
the app, before signing: `extraResources` always leaves out `node_modules`. Locally the app is signed ad hoc and
not notarized: it opens on your own Mac, but on another one Gatekeeper refuses it. Try it with another data folder
while your own Hooivork runs:

```sh
HOOIVORK_HOME=/tmp/hooivork-test electron/release/mac-arm64/Hooivork.app/Contents/MacOS/Hooivork --port 7823
```

### Installing your own build

```sh
npm run install:app                  # build, then quit Hooivork, replace /Applications/Hooivork.app and start it again
npm run install:app -- --on-quit     # build, and replace it when you quit Hooivork yourself
```

To use what is in your checkout (also uncommitted changes) as your daily Hooivork, without a release
(`scripts/install-app.ts`):

- The installed app is left alone until the new one is built, its signature is checked and it is copied next to the
  installed one. When the build fails, nothing changes. When replacing it fails, the old app is put back and started.
- **Quitting cuts off the running Claude turns.** With `--on-quit` you choose the moment.
- It can run in Hooivork itself, eg. by Claude in a conversation: a detached process does the replacing. That one logs
  to `~/Library/Logs/Hooivork/install-app.log`, and shows a notification when it fails.
- It signs with WebHare's Developer ID when that certificate is in your keychain, so macOS sees the same app: it keeps
  its permissions (notifications, access to folders) and still updates itself. Without the certificate it signs ad hoc,
  and loses both.
- The version stays the one in `package.json`, so a newer release replaces your build through the normal update.
- macOS may ask to let your terminal manage other apps (System Settings > Privacy & Security > App Management).
- `--target <path>` installs it elsewhere, `--no-build` installs the last build again.

### Signing, notarizing and releasing

`.github/workflows/app.yml` builds both architectures on a macOS runner, signs them with the hardened runtime
(entitlements in `electron/resources/entitlements.mac.plist`: JIT for V8 and Bun, library validation off, Apple
Events for Terminal) and notarizes them. Not sandboxed: the App Sandbox would cut Claude Code off from your folders
and tools, which is also why the app isn't in the Mac App Store.

- **Pushing a tag `v<version>`** (as for npm, see doc/development.md) also builds the app and uploads it, with
  `latest-mac.yml`, to a **draft** GitHub release for that version. Publishing that release makes installed apps
  update. The tag must match the version in `package.json` and `electron/package.json` (`npm version` keeps them
  the same, see `scripts/syncversion.ts`).
- **By hand** (Actions → App → Run workflow, or `gh workflow run app.yml`) it only builds, and keeps the `.dmg`s
  and `.zip`s as an artifact of the run. With `publish` it uploads them to the draft release.

Its secrets and variables come from WebHare's portal (`data/github-projects.yaml` in webhare_portal: the
`apple-notarization` template, through `macos-app`), the same ones Polly and agent-radar sign and notarize with:

| Name | Kind | What |
|---|---|---|
| `MACOS_CERTIFICATE_P12` | secret | The team's "Developer ID Application: WebHare bv (MF6WPNPK5H)" certificate with its private key, a `.p12` in base64 |
| `MACOS_CERTIFICATE_PASSWORD` | secret | The password of that `.p12` |
| `NOTARY_API_KEY` | secret | An App Store Connect API key with the Developer role (`.p8`, base64), for notarizing |
| `NOTARY_API_KEY_ID`, `NOTARY_API_ISSUER_ID` | variables | Its key id and issuer id |

The certificate belongs to the team, not to the app: no provisioning profile is needed.

## Limitations

- `prompt()` doesn't work in the page: Electron replaces it with one that throws "prompt() is not supported".
- Only for macOS: the packaging has no Windows or Linux targets.
- The `hooivork` command (macros, `hooivork run`) isn't installed by the app: install the npm package for it.
- Downloads, file pickers and printing in the page are untested.
- Only one Hooivork window: a link that opens a new one opens in your browser.
- The page's zoom (Ctrl+plus) and DevTools for the view have no buttons yet.
