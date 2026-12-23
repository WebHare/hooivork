/* The Electron app (see doc/electron.md): Hooivork in a window of its own, with each conversation's browser as a
   native view (a WebContentsView) over its Browser tab.

   - It takes the launcher's place (src/server/launcher.ts): it starts the backend with an IPC channel, restarts it
     when it asks, and stops it when the window closes. It reads the address to open, with the access token, from the
     backend's "Open:" line. From the sources it runs src/server/main.ts with Node from the PATH (or HOOIVORK_NODE);
     packaged (see doc/electron.md, "Packaging") it runs the npm package in Resources/hooivork with Electron's own
     Node, and with the PATH of the user's login shell.
   - The backend runs with HOOIVORK_ELECTRON=1, and asks this app for the conversations' browsers (browser.open, see
     src/shared/electron.ts). Each is a WebContentsView in the window, with its own session in the conversation's
     folder. The backend drives it with Playwright over CDP, through CdpBrowserProxy (cdpproxy.ts) and the view's
     webContents.debugger.
   - The Hooivork page places the view over its Browser tab with window.hooivorkElectron.showBrowser (preload.ts).
     A view that isn't shown stays in the window, off-screen: a view removed from the window stops rendering, so
     the screencast to browsers and Claude's screenshots would stop (see spikes/electron-webview, pull request #57). */

import { app, BrowserWindow, dialog, ipcMain, session, shell, WebContentsView, type Session } from "electron";
import { execFile, fork, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { isBackendToElectron, isBrowserRect, type BackendToElectron, type BrowserRect, type ElectronToBackend } from "../../src/shared/electron.ts";
import { CdpBrowserProxy } from "./cdpproxy.ts";
import { startUpdates } from "./updates.ts";

/** Hooivork's files: packaged the npm package in Resources/hooivork, otherwise the repository (this runs as
    electron/dist/main.cjs) */
const root = app.isPackaged ? path.join(process.resourcesPath, "hooivork") : path.resolve(__dirname, "../..");
/** The backend: packaged the built one, otherwise the sources' (HOOIVORK_BACKEND: another script, eg.
    dist/server/main.js or a test's) */
const backendScript = process.env.HOOIVORK_BACKEND ? path.resolve(process.env.HOOIVORK_BACKEND)
  : path.join(root, app.isPackaged ? "dist/server/main.js" : "src/server/main.ts");
/** Where views that aren't shown go: off-screen, but in the window */
const parkedX = -20000;
const defaultSize = { width: 1280, height: 800 };

/** The arguments for the backend: ours, without Chromium's */
const backendArgs = process.argv.slice(app.isPackaged ? 1 : 2).filter(arg => arg !== "." && !/^--(no-sandbox|disable-gpu|enable-logging|inspect|remote-debugging)/.test(arg) && !arg.endsWith("main.cjs"));

let window: BrowserWindow | null = null;
let backend: ChildProcess | null = null;
let quitting = false;
/** The address of the Hooivork page, with the token */
let hooivorkUrl = "";

interface ConversationView {
  convId: string;
  view: WebContentsView;
  proxy: CdpBrowserProxy;
  /** The size the Browser tabs in browsers ask for, used while it isn't shown */
  parkedSize: { width: number; height: number };
  /** Something is loaded in it: before that, emulating a size crashes Electron */
  ready: boolean;
  /** The size it emulates while off-screen, if it does */
  emulated: string | null;
  /** Electron's callbacks for the page's dialogs, see openView */
  dialogs: Set<(accept: boolean, text: string) => void>;
}
const views = new Map<string, ConversationView>();
/** The conversation whose view is shown, and where */
let shown: { convId: string; rect: BrowserRect } | null = null;

function toBackend(msg: ElectronToBackend) {
  if (backend?.connected)
    backend.send(msg);
}

/* --- The backend --- */

/** The PATH of the user's login shell. An app started from the Finder or the Dock gets launchd's bare PATH
    (/usr/bin:/bin:/usr/sbin:/sbin), without Homebrew, nvm and the like: Claude's Bash tool, git and the MCP servers
    started with npx would not be found. Asked once, as a terminal would get it; null if that fails */
function loginShellPath(): Promise<string | null> {
  const shell = process.env.SHELL || "/bin/zsh";
  const marker = "__HOOIVORK_PATH__";
  return new Promise(resolve => {
    execFile(shell, ["-ilc", `printf '%s%s%s' ${marker} "$PATH" ${marker}`], { timeout: 10_000, env: { ...process.env, DISABLE_AUTO_UPDATE: "true" } }, (error, stdout) => {
      const found = new RegExp(`${marker}(.*?)${marker}`).exec(stdout ?? "");
      if (!found?.[1])
        console.error(`Couldn't get the PATH from ${shell}: ${error?.message ?? "no output"}`);
      resolve(found?.[1] || null);
    });
  });
}

/** The environment for the backend. Packaged: the login shell's PATH, and Electron's own Node runs it
    (ELECTRON_RUN_AS_NODE, which the backend removes again for its own children, see src/server/main.ts) */
let backendEnv: Promise<NodeJS.ProcessEnv> | null = null;
function getBackendEnv(): Promise<NodeJS.ProcessEnv> {
  backendEnv ??= (async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOOIVORK_ELECTRON: "1", ELECTRON_RUN_AS_NODE: undefined };
    if (app.isPackaged) {
      env.PATH = await loginShellPath() ?? env.PATH;
      env.ELECTRON_RUN_AS_NODE = "1";
    }
    return env;
  })();
  return backendEnv;
}

async function startBackend() {
  const child = fork(backendScript, backendArgs, {
    execPath: app.isPackaged ? process.execPath : process.env.HOOIVORK_NODE || "node",
    cwd: root,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: await getBackendEnv()
  });
  backend = child;
  let restart = false;
  /** The backend's last lines on stderr, to show when it stops with an error: a packaged app has no terminal */
  const errors: string[] = [];
  createInterface({ input: child.stderr! }).on("line", line => {
    console.error(line);
    errors.push(line);
    if (errors.length > 20)
      errors.shift();
  });
  createInterface({ input: child.stdout! }).on("line", line => {
    console.log(line);
    const open = /^\s*Open:\s+(\S+)/.exec(line);
    if (open) {
      hooivorkUrl = open[1];
      showWindow();
    }
  });
  child.on("message", (msg: unknown) => {
    if (typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === "restart")
      restart = true;
    else if (isBackendToElectron(msg))
      void handleBackend(msg);
  });
  child.on("error", e => console.error(`Hooivork's backend: ${e.message}`));
  child.on("exit", code => {
    backend = null;
    for (const convId of [...views.keys()])
      closeView(convId);
    if (restart && !quitting) {
      console.error("Restarting Hooivork's backend");
      void startBackend();
    } else {
      const failed = !quitting && code;
      quitting = true;
      if (failed) {
        console.error(`Hooivork's backend stopped (${code})`);
        void showStopped(code, errors).finally(() => app.quit());
      } else
        app.quit();
    }
  });
}

/** Tell the user why the backend stopped, before the app quits */
async function showStopped(code: number, errors: string[]) {
  //Wait for the lines still on their way through the pipe
  await new Promise(resolve => setTimeout(resolve, 100));
  const inUse = errors.map(line => /^Cannot listen on (\S+):(\d+): .*EADDRINUSE/.exec(line)).find(Boolean);
  const message = inUse
    ? `Hooivork can't start: port ${inUse[2]} is already in use`
    : `Hooivork's backend stopped (exit code ${code})`;
  const hint = inUse
    ? `Another program listens on ${inUse[1]}:${inUse[2]}, probably Hooivork itself started in another way (npm start, npm run dev or the hooivork command). Stop that one and start the app again.`
    : "";
  const detail = [hint, errors.join("\n")].filter(Boolean).join("\n\n");
  const options = { type: "error" as const, title: "Hooivork", message, detail, buttons: ["Quit"] };
  await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
}

async function handleBackend(msg: BackendToElectron) {
  switch (msg.type) {
    case "browser.open":
      try {
        await openView(msg.convId, msg.dir);
        toBackend({ type: "browser.opened", convId: msg.convId });
      } catch (e) {
        toBackend({ type: "browser.opened", convId: msg.convId, error: (e as Error).message });
      }
      break;
    case "browser.cdp":
      void views.get(msg.convId)?.proxy.handle(msg.message);
      break;
    case "browser.resize": {
      const entry = views.get(msg.convId);
      if (entry) {
        entry.parkedSize = { width: Math.round(msg.width), height: Math.round(msg.height) };
        placeView(entry);
      }
      break;
    }
    case "browser.close":
      closeView(msg.convId);
      break;
  }
}

/* --- The window --- */

function showWindow() {
  if (window) {
    void window.loadURL(hooivorkUrl); //after a restart of the backend: its token may have changed
    return;
  }
  const origin = new URL(hooivorkUrl).origin;
  window = new BrowserWindow({
    width: 1400,
    height: 900,
    title: "Hooivork",
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false }
  });
  /* Only Hooivork in this window: other sites go to the user's browser. So does a new window of Hooivork itself:
     the conversations' views only show in this one, and there its Browser tab gets the screencast */
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url))
      void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== origin) {
      event.preventDefault();
      if (/^https?:/.test(url))
        void shell.openExternal(url);
    }
  });
  window.on("resize", () => {
    for (const entry of views.values())
      placeView(entry);
  });
  window.on("closed", () => {
    window = null;
    stop();
  });
  /* The page of a version that didn't send a cache-control yet may still be in the cache, and would show the old UI
     after an update */
  const opened = window;
  void window.webContents.session.clearCache().catch(() => { }).then(() => {
    if (!opened.isDestroyed())
      return opened.loadURL(hooivorkUrl);
  });
}

/** Show the conversation's view where the Hooivork page asks, or keep it off-screen */
function placeView(entry: ConversationView) {
  if (shown?.convId === entry.convId && window) {
    const zoom = window.webContents.getZoomFactor();
    const { x, y, width, height } = shown.rect;
    if (entry.emulated) {
      entry.emulated = null;
      entry.view.webContents.disableDeviceEmulation();
    }
    entry.view.setBounds({ x: Math.round(x * zoom), y: Math.round(y * zoom), width: Math.round(width * zoom), height: Math.round(height * zoom) });
  } else {
    entry.view.setBounds({ x: parkedX, y: 0, ...entry.parkedSize });
    //Chromium doesn't resize a view that is off-screen: give the page the Browser tab's size by emulating it
    const emulate = JSON.stringify(entry.parkedSize);
    if (entry.ready && entry.emulated !== emulate) {
      entry.emulated = emulate;
      entry.view.webContents.enableDeviceEmulation({
        screenPosition: "desktop",
        screenSize: entry.parkedSize,
        viewPosition: { x: 0, y: 0 },
        deviceScaleFactor: 0,
        viewSize: entry.parkedSize,
        scale: 1
      });
    }
  }
}

/* The dock icon's badge: the number of conversations waiting for the user (src/client/attentionbadge.ts). Electron
   doesn't have the page's navigator.setAppBadge, which an installed web app uses for it */
ipcMain.on("hooivork:setBadgeCount", (event, count: unknown) => {
  if (!window || event.sender !== window.webContents || typeof count !== "number" || !Number.isInteger(count) || count < 0 || count > 99_999)
    return;
  app.setBadgeCount(count);
});

ipcMain.on("hooivork:showBrowser", (event, convId: unknown, rect: unknown) => {
  if (!window || event.sender !== window.webContents || typeof convId !== "string")
    return;
  const previous = shown?.convId;
  if (rect !== null && isBrowserRect(rect) && rect.width > 0 && rect.height > 0)
    shown = { convId, rect };
  else if (shown?.convId === convId)
    shown = null;
  for (const id of new Set([previous, convId]))
    if (id && views.has(id))
      placeView(views.get(id)!);
  //While it is shown, someone looks at it: the backend doesn't close it by itself
  if (previous !== shown?.convId) {
    if (previous)
      toBackend({ type: "browser.shown", convId: previous, shown: false });
    if (shown)
      toBackend({ type: "browser.shown", convId: shown.convId, shown: true });
  }
});

/* --- The conversations' views --- */

/** The session for the profile in `dir`: the conversation's cookies and storage, kept in its folder */
function profileSession(convId: string, dir: string): Session {
  const fromPath = (session as { fromPath?: (dir: string) => Session }).fromPath;
  const profile = path.join(dir, "electron");
  mkdirSync(profile, { recursive: true });
  const ses = fromPath ? fromPath(profile) : session.fromPartition(`persist:hooivork-${convId}`);
  //Nothing that reaches outside the page: no notifications, camera, microphone, location, ...
  ses.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === "clipboard-sanitized-write" || permission === "fullscreen"));
  return ses;
}

async function openView(convId: string, dir: string) {
  if (views.has(convId))
    throw new Error("It is open already");
  if (!window)
    throw new Error("The Hooivork window isn't open");
  if (!path.isAbsolute(dir))
    throw new Error("The profile must be an absolute path");

  const view = new WebContentsView({
    webPreferences: { session: profileSession(convId, dir), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  });
  const contents = view.webContents;
  //One page per conversation: a link to a new window, or a popup, opens in the page itself
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url))
      void contents.loadURL(url);
    return { action: "deny" };
  });
  //Only web pages, as in the backend's checkBrowserUrl
  const onlyWeb = (event: { preventDefault(): void }, url: string) => {
    if (!/^(https?:|about:blank)/.test(url))
      event.preventDefault();
  };
  contents.on("will-navigate", onlyWeb);
  contents.on("will-redirect", onlyWeb);

  const entry: ConversationView = { convId, view, proxy: null!, parkedSize: { ...defaultSize }, ready: false, emulated: null, dialogs: new Set() };
  /* The page's alert, confirm and prompt are answered in Hooivork (the Browser tab's dialog bar) or by Claude, both
     over CDP (Page.handleJavaScriptDialog): not with Electron's message box, which an answer over CDP doesn't close,
     and Electron would answer a prompt with Cancel right away. Electron shows it from its internal -run-dialog event:
     its callback is kept until the view closes, when the dialog is gone anyway */
  const events = contents as unknown as NodeJS.EventEmitter;
  events.removeAllListeners("-run-dialog");
  events.on("-run-dialog", (_info: unknown, callback: (accept: boolean, text: string) => void) => entry.dialogs.add(callback));
  views.set(convId, entry);
  window.contentView.addChildView(view);
  placeView(entry);
  try {
    //CDP commands sent to a view that never loaded anything hang: load a page first
    await contents.loadURL("about:blank");
    contents.debugger.attach("1.3");
    entry.ready = true;
    placeView(entry);
    if (shown?.convId === convId) //the Browser tab asked before the view was there
      toBackend({ type: "browser.shown", convId, shown: true });
  } catch (e) {
    closeView(convId);
    throw e;
  }
  entry.proxy = new CdpBrowserProxy({
    debugger: contents.debugger,
    getURL: () => contents.getURL(),
    getTitle: () => contents.getTitle(),
    getUserAgent: () => contents.getUserAgent(),
    close: () => closeView(convId)
  }, message => toBackend({ type: "browser.cdp", convId, message }));
  contents.on("render-process-gone", () => closeView(convId));
}

function closeView(convId: string) {
  const entry = views.get(convId);
  if (!entry)
    return;
  views.delete(convId);
  if (shown?.convId === convId)
    shown = null;
  entry.proxy?.pageGone();
  try {
    entry.view.webContents.debugger.detach();
  } catch {
    //not attached
  }
  entry.dialogs.clear();
  window?.contentView.removeChildView(entry.view);
  entry.view.webContents.close();
  toBackend({ type: "browser.closed", convId });
}

/* --- The app --- */

function stop() {
  if (quitting)
    return;
  quitting = true;
  if (backend)
    backend.kill("SIGTERM"); //it closes its browsers and exits; then the app quits (see startBackend)
  else
    app.quit();
}

app.on("window-all-closed", stop);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, stop);

/* One app at a time: a second one would start a second backend for the same data folder. Starting it again brings
   the window of the first to the front */
if (!app.requestSingleInstanceLock()) {
  quitting = true;
  app.quit();
} else {
  app.on("second-instance", () => {
    if (window) {
      if (window.isMinimized())
        window.restore();
      window.focus();
    }
  });
  void app.whenReady().then(() => {
    void startBackend();
    if (app.isPackaged)
      startUpdates();
  });
}
