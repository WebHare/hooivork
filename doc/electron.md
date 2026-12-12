# The Electron app

Hooivork can also run as an app of its own, in Electron. It is the same backend and the same UI; the difference is
the conversations' browsers (see [browser.md](browser.md)): in the Electron app each is a **native view** of the
page, over the conversation's Browser tab, instead of a screencast of a headless Chrome. You scroll, type, select
text and use input methods in it as in any browser window, and Claude drives that same page with the same tools.
Browsers that show Hooivork at the same time (another computer through a listener, a second window) keep getting a
screencast of it.

It is a first version: it runs from the sources, it isn't packaged as an installable app yet.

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

`npm run electron` builds the app (`npm run build:electron`: `electron/src/main.ts` and `preload.ts` into
`electron/dist/` with esbuild) and starts it. The backend runs with the Node on your `PATH` (24 or newer), or the one in
`HOOIVORK_NODE`. `HOOIVORK_BACKEND` starts another backend script instead of `src/server/main.ts` (eg.
`dist/server/main.js`, or a test's). Closing the window stops the backend, and the backend stopping closes the app.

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

## Limitations

- `prompt()` doesn't work in the page: Electron replaces it with one that throws "prompt() is not supported".
- Not packaged: no installer, no app icon, no auto-update. It needs the repository and a Node 24 on the `PATH`.
- Downloads, file pickers and printing in the page are untested.
- Only one Hooivork window: a link that opens a new one opens in your browser.
- The page's zoom (Ctrl+plus) and DevTools for the view have no buttons yet.
