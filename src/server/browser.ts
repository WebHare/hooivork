/* The conversation's browser (see doc/browser.md): a real Chromium page per conversation, owned by the backend.
   Claude drives it with its browser tools (browsertools.ts), and every browser that shows the conversation's Browser
   tab gets a screencast of it and sends the user's input back (push.ts). So Claude, and the user in any browser,
   see and use the same page.

   Each conversation with an open browser has its own Chromium process with its own profile in the conversation's
   folder (getConversationBrowserDir), so conversations share no logins and logins survive closing it. Chromium is
   started through Playwright, which talks to it over a pipe: there is no debugging port that other processes on the
   machine could reach.

   When the backend runs in the Electron app, the page is a WebContentsView in the Electron window instead, which
   Playwright drives over CDP through the app (electronbrowser.ts). Sizing and closing the page differ, see
   BrowserHost; everything else is the same Playwright page.

   The headless page gets its size from Hooivork alone, over its own CDP session: Playwright has no viewport for it
   (viewport: null). Two CDP sessions that both set the page's metrics undo each other's, and browser_emulate (a
   device's size, pixel ratio and mobile layout) needs to set them. */

import { EventEmitter } from "node:events";
import { mkdir } from "node:fs/promises";
import { chromium, type BrowserContext, type CDPSession, type Dialog, type Page } from "playwright-core";
import type { BrowserDialog, BrowserEmulation, BrowserFrame, BrowserInput, BrowserState } from "../shared/browser.ts";
import { browserSizeRange } from "../shared/browser.ts";
import { getConversationBrowserDir } from "./config.ts";
import { openElectronView, useElectronBrowsers } from "./electronbrowser.ts";

/** A conversation's page, as far as the browser tools and the screencast need it: CDP commands and events */
export interface ConversationPage {
  /** Send a CDP command to the page */
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  /** Listen to a CDP event of the page. Returns the function that stops listening */
  on(event: string, listener: (params: any) => void): () => void;
}

/** Where the page runs: what differs between a headless Chrome and a view in the Electron window */
interface BrowserHost {
  /** The size the Browser tab asks for (or browser_emulate sets). A headless page gets that viewport; a view in
      Electron only while it isn't shown in the Electron window, where it has the size of its place */
  setSize(size: { width: number; height: number }): Promise<void>;
  /** Close the page (and its Chrome) */
  close(): Promise<void>;
  /** In the Electron app: whether its view is shown in the Electron window (and so being looked at) */
  isShown?(): boolean;
}

/** Gets the frames of a screencast */
export type FrameSink = (frame: BrowserFrame) => void;

/** The shortest lifetime of a prompt cache: a browser whose conversation has no response yet closes this long after
    it was last used, as if its cache had been written then */
export const shortestCacheLifetime = 5 * 60_000;

/** What decides when the browsers close by themselves (see browserexpiry.ts) */
export interface BrowserExpiryPolicy {
  /** When the conversation's prompt cache expires (ms), null if it has none yet. Throws when the conversation is gone */
  promptCacheExpiry(convId: string): Promise<number | null>;
  /** Whether a turn of the conversation runs: its cache doesn't expire meanwhile */
  isRunning(convId: string): boolean;
}
const defaultSize = { width: 1280, height: 800 };
/** How many console messages and network requests are kept for the browser tools */
const logLimit = 300;

export interface ConsoleEntry {
  time: string;
  type: string;
  text: string;
}

export interface NetworkEntry {
  time: string;
  method: string;
  url: string;
  resourceType: string;
  /** The HTTP status, 0 if the request failed (see `failure`) */
  status: number;
  failure: string;
}

/** Only web pages: no file:, javascript:, data:, chrome: etc. */
export function checkBrowserUrl(url: string): string {
  const trimmed = url.trim();
  if (trimmed === "about:blank")
    return trimmed;
  let parsed: URL;
  try {
    parsed = new URL(/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    throw new Error(`Not a valid address: ${url}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error(`Only http: and https: addresses can be opened, not ${parsed.protocol}`);
  return parsed.href;
}

class PlaywrightPage implements ConversationPage {
  private cdp: CDPSession;

  constructor(cdp: CDPSession) {
    this.cdp = cdp;
  }

  send(method: string, params?: Record<string, unknown>) {
    return this.cdp.send(method as Parameters<CDPSession["send"]>[0], params as never);
  }

  on(event: string, listener: (params: any) => void) {
    this.cdp.on(event as never, listener);
    return () => void this.cdp.off(event as never, listener);
  }
}

/** One conversation's open browser */
export class ConversationBrowser {
  readonly workspaceId: string;
  readonly convId: string;
  readonly page: Page;
  readonly cdp: ConversationPage;
  private host: BrowserHost;
  private manager: BrowserManager;
  private sinks = new Set<FrameSink>();
  private screencasting = false;
  private lastFrame: BrowserFrame | null = null;
  /** The page's size: the emulated one, else the one the Browser tab asks for */
  private size = { ...defaultSize };
  /** The size the Browser tab asks for, also while an emulation decides the page's size */
  private tabSize = { ...defaultSize };
  /** The device browser_emulate emulates, if any */
  private emulation: BrowserEmulation | null = null;
  /** Whether the emulation set the page's metrics (size, pixel ratio, mobile) */
  private metricsEmulated = false;
  private history = { canGoBack: false, canGoForward: false };
  private loading = false;
  private title = "";
  /** The dialog that waits for an answer, if any */
  private dialog: Dialog | null = null;
  /** Who waits for the next dialog, see nextDialog */
  private dialogWaiters = new Set<() => void>();
  /** Checks the title every second, which pages also change without loading (document.title). Also while nobody
      watches the screencast: in the Electron app the Browser tab shows the page natively, without watching it */
  private titleTimer: ReturnType<typeof setInterval> | null = null;
  private consoleLog: ConsoleEntry[] = [];
  private networkLog: NetworkEntry[] = [];
  private closed = false;
  lastUsed = Date.now();
  /** When it closes by itself as last worked out (see BrowserManager.closeExpired): it's only worked out again then */
  expires = 0;

  constructor(manager: BrowserManager, workspaceId: string, convId: string, host: BrowserHost, context: BrowserContext, page: Page, cdp: CDPSession) {
    this.manager = manager;
    this.workspaceId = workspaceId;
    this.convId = convId;
    this.host = host;
    this.page = page;
    this.cdp = new PlaywrightPage(cdp);

    this.cdp.on("Page.screencastFrame", (params: { data: string; sessionId: number; metadata: { deviceWidth: number; deviceHeight: number } }) => {
      void this.cdp.send("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => { });
      this.lastFrame = { data: params.data, width: Math.round(params.metadata.deviceWidth), height: Math.round(params.metadata.deviceHeight) };
      for (const sink of this.sinks)
        sink(this.lastFrame);
    });

    page.on("console", msg => this.log(this.consoleLog, { time: new Date().toISOString(), type: msg.type(), text: msg.text() }));
    page.on("pageerror", error => this.log(this.consoleLog, { time: new Date().toISOString(), type: "pageerror", text: error.stack || error.message }));
    page.on("requestfinished", request => void request.response().then(response => this.log(this.networkLog, {
      time: new Date().toISOString(), method: request.method(), url: request.url(), resourceType: request.resourceType(), status: response?.status() ?? 0, failure: ""
    })).catch(() => { }));
    page.on("requestfailed", request => this.log(this.networkLog, {
      time: new Date().toISOString(), method: request.method(), url: request.url(), resourceType: request.resourceType(), status: 0, failure: request.failure()?.errorText ?? "failed"
    }));
    /* A dialog (alert, confirm, prompt) blocks the page until it is answered: by Claude (browser_handle_dialog) or the
       user (the bar in the Browser tab, see handleDialog). Leaving a page (beforeunload) is always allowed */
    page.on("dialog", dialog => {
      this.log(this.consoleLog, { time: new Date().toISOString(), type: "dialog", text: `${dialog.type()}: ${dialog.message()}` });
      if (dialog.type() === "beforeunload") {
        void dialog.accept().catch(() => { });
        return;
      }
      this.dialog = dialog;
      for (const waiter of this.dialogWaiters)
        waiter();
      this.dialogWaiters.clear();
      this.changed();
    });
    /* A dialog answered elsewhere, eg. over another CDP session of the page, or one that closed with its page */
    void this.cdp.send("Page.enable").catch(() => { });
    this.cdp.on("Page.javascriptDialogClosed", () => {
      if (this.dialog) {
        this.dialog = null;
        this.changed();
      }
    });
    //One page per conversation: a popup or a link to a new tab opens in the page itself
    context.on("page", popup => {
      if (popup === page)
        return;
      void popup.waitForURL(url => url.href !== "about:blank", { waitUntil: "commit", timeout: 10_000 }).catch(() => { }).then(async () => {
        const url = popup.url();
        await popup.close().catch(() => { });
        if (url && url !== "about:blank")
          await page.goto(url).catch(() => { });
      });
    });
    page.on("framenavigated", frame => {
      if (frame === page.mainFrame())
        void this.updateHistory();
    });
    page.on("load", () => void this.updateTitle().then(() => this.setLoading(false)));
    page.on("domcontentloaded", () => void this.updateTitle().then(() => this.changed()));
    page.on("close", () => void this.close());
    this.titleTimer = setInterval(() => {
      const before = this.title;
      void this.updateTitle().then(() => {
        if (this.title !== before)
          this.changed();
      });
    }, 1000);
    this.titleTimer.unref?.();
    context.on("close", () => void this.close());
  }

  private log<T>(list: T[], entry: T) {
    list.push(entry);
    if (list.length > logLimit)
      list.splice(0, list.length - logLimit);
  }

  private async updateTitle() {
    if (!this.dialog) //the page doesn't answer while a dialog is open
      this.title = await this.page.title().catch(() => this.title);
  }

  /** The title as last seen: reading it from the page waits while a dialog is open */
  getTitle() {
    return this.title;
  }

  getDialog(): BrowserDialog | null {
    return this.dialog ? { type: this.dialog.type(), message: this.dialog.message(), defaultValue: this.dialog.defaultValue() } : null;
  }

  /** Runs `action` until it ends or a dialog opens, whichever comes first: an action that opens a dialog
      (eg. a click on a button that confirms) only ends once the dialog is answered */
  async untilDialog<T>(action: Promise<T>): Promise<T | void> {
    let waiter: (() => void) | undefined;
    const opened = new Promise<void>(resolve => {
      waiter = resolve;
      this.dialogWaiters.add(resolve);
    });
    action.catch(() => { }); //it may fail after the dialog, when no one waits for it any more
    try {
      return await Promise.race([action, opened]);
    } finally {
      this.dialogWaiters.delete(waiter!);
    }
  }

  /** Answer the open dialog: accept (with the text for a prompt) or dismiss (Cancel) */
  async handleDialog(accept: boolean, promptText?: string) {
    this.touch();
    const dialog = this.dialog;
    if (!dialog)
      throw new Error("There is no dialog open");
    this.dialog = null;
    this.log(this.consoleLog, { time: new Date().toISOString(), type: "dialog", text: `${dialog.type()} ${accept ? "accepted" : "dismissed"}` });
    try {
      await (accept ? dialog.accept(promptText ?? dialog.defaultValue()) : dialog.dismiss());
    } finally {
      this.changed();
    }
  }

  private setLoading(loading: boolean) {
    if (this.loading !== loading) {
      this.loading = loading;
      this.changed();
    }
  }

  private async updateHistory() {
    try {
      const { currentIndex, entries } = await this.cdp.send("Page.getNavigationHistory") as { currentIndex: number; entries: unknown[] };
      this.history = { canGoBack: currentIndex > 0, canGoForward: currentIndex < entries.length - 1 };
    } catch {
      //closing
    }
    this.changed();
  }

  private changed() {
    if (!this.closed)
      this.manager.emit("state", this.convId, this.getState());
  }

  getState(): BrowserState {
    return {
      workspaceId: this.workspaceId,
      convId: this.convId,
      url: this.page.url(),
      title: this.title,
      loading: this.loading,
      dialog: this.getDialog(),
      ...this.history,
      ...this.size,
      emulation: this.emulation
    };
  }

  touch() {
    this.lastUsed = Date.now();
  }

  /** Someone looks at it: a Browser tab watches its screencast, or shows it natively in the Electron app */
  isWatched() {
    return this.sinks.size > 0 || Boolean(this.host.isShown?.());
  }

  async navigate(url: string) {
    this.touch();
    const target = checkBrowserUrl(url);
    this.setLoading(true);
    try {
      return await this.page.goto(target, { waitUntil: "load", timeout: 30_000 });
    } finally {
      this.setLoading(false);
    }
  }

  async goBack() {
    this.touch();
    await this.page.goBack({ timeout: 30_000 });
  }

  async goForward() {
    this.touch();
    await this.page.goForward({ timeout: 30_000 });
  }

  async reload() {
    this.touch();
    await this.page.reload({ timeout: 30_000 });
  }

  /** The page size the Browser tab shows it at. The last tab that asks decides. While browser_emulate sets the size,
      it only counts again once the emulation ends */
  async setSize(width: number, height: number) {
    const size = {
      width: Math.round(Math.min(browserSizeRange.max, Math.max(browserSizeRange.min, width))),
      height: Math.round(Math.min(browserSizeRange.max, Math.max(browserSizeRange.min, height)))
    };
    const same = size.width === this.tabSize.width && size.height === this.tabSize.height;
    this.tabSize = size;
    if (same && size.width === this.size.width && size.height === this.size.height)
      return;
    if (this.emulation?.width && this.emulation.height)
      return;
    await this.resize();
  }

  /** Emulate a device (browser_emulate), or stop with null. It stays until it is stopped or the browser closes,
      also when the page navigates */
  async emulate(emulation: BrowserEmulation | null) {
    this.touch();
    this.emulation = emulation;
    await this.cdp.send("Emulation.setTouchEmulationEnabled", emulation?.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await this.cdp.send("Emulation.setUserAgentOverride", { userAgent: emulation?.userAgent ?? "" }); //empty: the browser's own
    await this.cdp.send("Emulation.setEmulatedMedia", { features: emulation?.colorScheme ? [{ name: "prefers-color-scheme", value: emulation.colorScheme }] : [] });
    await this.resize();
  }

  /** Size the page as the emulation and the Browser tab say */
  private async resize() {
    const size = { width: this.emulation?.width ?? this.tabSize.width, height: this.emulation?.height ?? this.tabSize.height };
    const changed = size.width !== this.size.width || size.height !== this.size.height;
    this.size = size;
    await this.applyMetrics();
    if (changed && this.screencasting) { //the frames' maximum size follows the page's
      await this.stopScreencast();
      await this.startScreencast();
    }
    this.changed();
  }

  /** Set the page's metrics: the emulated device's, or the size through the host */
  private async applyMetrics() {
    const emulation = this.emulation;
    if (emulation && (emulation.width || emulation.height || emulation.deviceScaleFactor || emulation.mobile)) {
      await this.cdp.send("Emulation.setDeviceMetricsOverride", { ...this.size, deviceScaleFactor: emulation.deviceScaleFactor ?? 0, mobile: emulation.mobile });
      this.metricsEmulated = true;
      return;
    }
    if (this.metricsEmulated) { //back to the page's own metrics (in Electron: the view's size)
      this.metricsEmulated = false;
      await this.cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => { });
    }
    await this.host.setSize(this.size);
  }

  /** Take a screenshot with Playwright. It resets an emulated device pixel ratio, so set that again afterwards.
      Chrome ignores the same metrics as last time from this session, so clear them first */
  async screenshot<T>(take: (page: Page) => Promise<T>): Promise<T> {
    try {
      return await take(this.page);
    } finally {
      if (this.metricsEmulated && !this.closed) {
        await this.cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => { });
        await this.applyMetrics().catch(() => { });
      }
    }
  }

  /** Start sending frames to `sink`. It gets the last frame right away. Returns the function that stops it */
  watch(sink: FrameSink) {
    this.touch();
    this.sinks.add(sink);
    if (this.lastFrame)
      sink(this.lastFrame);
    void this.startScreencast();
    return () => {
      this.sinks.delete(sink);
      this.touch();
      if (!this.sinks.size)
        void this.stopScreencast();
    };
  }

  private stopTitleTimer() {
    if (this.titleTimer)
      clearInterval(this.titleTimer);
    this.titleTimer = null;
  }

  private async startScreencast() {
    if (this.screencasting || this.closed)
      return;
    this.screencasting = true;
    this.lastFrame = null;
    await this.cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: this.size.width, maxHeight: this.size.height, everyNthFrame: 1 }).catch(() => {
      //It fails while the page swaps its renderer, eg. during its first navigation: try again while someone watches
      this.screencasting = false;
      if (this.sinks.size && !this.closed)
        setTimeout(() => void this.startScreencast(), 250);
    });
    /* The screencast only sends a frame when the page changes: a page that is done (or one that was resized, which
       restarts the screencast) may send none. Then send a screenshot */
    setTimeout(() => void this.sendStillFrame(), 300);
  }

  private async sendStillFrame() {
    if (this.lastFrame || !this.screencasting || !this.sinks.size)
      return;
    try {
      //The page's own size: it may differ from the one asked for (eg. shown in the Electron window, or a resize failed)
      const metrics = await this.cdp.send("Page.getLayoutMetrics").catch(() => null) as { cssLayoutViewport?: { clientWidth: number; clientHeight: number } } | null;
      const viewport = metrics?.cssLayoutViewport;
      const size = viewport && viewport.clientWidth > 0 && viewport.clientHeight > 0 ? { width: Math.round(viewport.clientWidth), height: Math.round(viewport.clientHeight) } : { ...this.size };
      const data = await this.screenshot(page => page.screenshot({ type: "jpeg", quality: 70, timeout: 10_000 }));
      if (this.lastFrame || !this.screencasting)
        return; //a real frame came first
      this.lastFrame = { data: data.toString("base64"), ...size };
      for (const sink of this.sinks)
        sink(this.lastFrame);
    } catch {
      //navigating or closing: frames will come
    }
  }

  private async stopScreencast() {
    if (!this.screencasting)
      return;
    this.screencasting = false;
    this.lastFrame = null;
    await this.cdp.send("Page.stopScreencast").catch(() => { });
  }

  /** The user's input from the Browser tab (checked with isBrowserInput) */
  async input(input: BrowserInput) {
    this.touch();
    switch (input.kind) {
      case "mouse":
        await this.cdp.send("Input.dispatchMouseEvent", { type: input.type, x: input.x, y: input.y, button: input.button, clickCount: input.clickCount, modifiers: input.modifiers });
        break;
      case "wheel":
        await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: input.x, y: input.y, deltaX: input.deltaX, deltaY: input.deltaY, modifiers: input.modifiers });
        break;
      case "key":
        await this.cdp.send("Input.dispatchKeyEvent", {
          //"keyDown" with text types it, "rawKeyDown" is a key without text (Enter, arrows, shortcuts)
          type: input.type === "keyUp" ? "keyUp" : input.text ? "keyDown" : "rawKeyDown",
          key: input.key,
          code: input.code,
          windowsVirtualKeyCode: input.keyCode,
          text: input.type === "keyUp" ? undefined : input.text || undefined,
          modifiers: input.modifiers
        });
        break;
      case "text":
        await this.cdp.send("Input.insertText", { text: input.text });
        break;
    }
  }

  /** The console messages (and page errors and dialogs) since the last clear */
  getConsole() {
    return [...this.consoleLog];
  }

  getNetwork() {
    return [...this.networkLog];
  }

  clearLogs() {
    this.consoleLog = [];
    this.networkLog = [];
  }

  async close() {
    if (this.closed)
      return;
    this.closed = true;
    this.sinks.clear();
    this.stopTitleTimer();
    this.manager.forget(this);
    await this.host.close().catch(() => { });
  }
}

/** The open browsers, one per conversation. Emits "state" (convId, BrowserState | null) whenever one opens, closes,
    navigates or changes its size.
    A browser closes by itself when its conversation's prompt cache expires (setExpiryPolicy), unless a turn runs or
    someone looks at it */
export class BrowserManager extends EventEmitter {
  private browsers = new Map<string, ConversationBrowser>();
  private opening = new Map<string, Promise<ConversationBrowser>>();
  /** Where each conversation's browser was when it closed, to open it there again */
  private lastUrls = new Map<string, string>();
  private expiryTimer: ReturnType<typeof setInterval> | null = null;
  private policy: BrowserExpiryPolicy | null = null;

  /** Without one, a browser closes shortestCacheLifetime after its last use */
  setExpiryPolicy(policy: BrowserExpiryPolicy | null) {
    this.policy = policy;
  }

  get(convId: string) {
    return this.browsers.get(convId);
  }

  list() {
    return [...this.browsers.values()];
  }

  /** The conversation's browser, started if it isn't open. `url` navigates it there; without one a browser that is
      started opens where it was when it closed */
  async open(workspaceId: string, convId: string, url?: string) {
    let browser = this.browsers.get(convId);
    let restore: string | undefined;
    if (!browser) {
      let opening = this.opening.get(convId);
      if (!opening) {
        opening = this.launch(workspaceId, convId).finally(() => this.opening.delete(convId));
        this.opening.set(convId, opening);
      }
      browser = await opening;
      restore = url ? undefined : this.lastUrls.get(convId);
    }
    if (url)
      await browser.navigate(url);
    else if (restore) //where it was: that it doesn't load (any more) doesn't make opening fail, the page shows why
      await browser.navigate(restore).catch(() => { });
    return browser;
  }

  private async launch(workspaceId: string, convId: string) {
    const dir = getConversationBrowserDir(workspaceId, convId);
    await mkdir(dir, { recursive: true });
    let context: BrowserContext, host: BrowserHost, cdp: CDPSession;
    const electron = useElectronBrowsers();
    if (electron) {
      const view = await openElectronView(convId, dir);
      context = view.browser.contexts()[0];
      host = { setSize: async size => view.resize(size.width, size.height), close: () => view.close(), isShown: () => view.isShown() };
    } else {
      const launched = await launchChromium(dir);
      context = launched;
      host = {
        setSize: async size => void await cdp.send("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 0, mobile: false }),
        close: () => launched.close()
      };
    }
    let page: Page;
    try {
      page = context.pages()[0] ?? await context.newPage();
      cdp = await context.newCDPSession(page);
      if (!electron)
        await host.setSize(defaultSize);
    } catch (e) {
      await host.close().catch(() => { });
      throw e;
    }
    const browser = new ConversationBrowser(this, workspaceId, convId, host, context, page, cdp);
    this.browsers.set(convId, browser);
    this.expiryTimer ??= setInterval(() => void this.closeExpired(), 30_000);
    this.expiryTimer.unref?.();
    this.emit("state", convId, browser.getState());
    return browser;
  }

  /** Called by a browser that closed */
  forget(browser: ConversationBrowser) {
    if (this.browsers.get(browser.convId) !== browser)
      return;
    const url = browser.page.url();
    if (url && url !== "about:blank")
      this.lastUrls.set(browser.convId, url);
    this.browsers.delete(browser.convId);
    this.emit("state", browser.convId, null);
    if (!this.browsers.size && this.expiryTimer) {
      clearInterval(this.expiryTimer);
      this.expiryTimer = null;
    }
  }

  /** Close the conversation's browser, also one that is still starting */
  async close(convId: string) {
    await this.opening.get(convId)?.catch(() => { });
    await this.browsers.get(convId)?.close();
  }

  /** Close the browsers whose conversation's prompt cache expired, unless a turn runs or someone looks at them. The
      expiry is only worked out again once the last one known has passed: it only ever moves later */
  async closeExpired(now = Date.now()) {
    for (const browser of [...this.browsers.values()]) {
      if (browser.isWatched() || this.policy?.isRunning(browser.convId) || now < browser.expires)
        continue;
      let expires: number | null;
      try {
        expires = this.policy ? await this.policy.promptCacheExpiry(browser.convId) : null;
      } catch {
        expires = 0; //the conversation is gone
      }
      browser.expires = expires ?? browser.lastUsed + shortestCacheLifetime;
      if (now >= browser.expires)
        await browser.close();
    }
  }

  async closeAll() {
    await Promise.all([...this.opening.values()].map(opening => opening.catch(() => { })));
    await Promise.all(this.list().map(browser => browser.close()));
  }
}

/** Start Chromium with the profile in `dir`: the one in HOOIVORK_BROWSER, else the installed Google Chrome, else
    Playwright's own Chromium (`npx playwright install chromium`) */
async function launchChromium(dir: string): Promise<BrowserContext> {
  //No viewport: the page's size is set over Hooivork's own CDP session (see the top of this file)
  const options = { headless: true, viewport: null, args: ["--no-first-run", "--no-default-browser-check"] };
  const executablePath = process.env.HOOIVORK_BROWSER;
  if (executablePath)
    return chromium.launchPersistentContext(dir, { ...options, executablePath });
  try {
    return await chromium.launchPersistentContext(dir, { ...options, channel: "chrome" });
  } catch (chromeError) {
    try {
      return await chromium.launchPersistentContext(dir, options);
    } catch {
      throw new Error(`Cannot start a browser: install Google Chrome, or set HOOIVORK_BROWSER to the path of Chrome or Chromium (${(chromeError as Error).message.split("\n")[0]})`);
    }
  }
}

/** The browsers of this backend */
export const browsers = new BrowserManager();
