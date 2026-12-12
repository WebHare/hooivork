/* Tests for CdpBrowserProxy (electron/src/cdpproxy.ts), which makes an Electron view look like a browser with one
   page to Playwright. Without Electron: the debugger it talks to here is a real Chrome page, through a flattened CDP
   session over Chrome's DevTools WebSocket, which behaves as webContents.debugger does (commands without a session
   id go to the page, its own targets keep their session ids). Skipped when no Chrome can be started (set
   HOOIVORK_BROWSER to its path, or install Google Chrome) */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import { chromium, type BrowserContext, type ConnectOverCDPTransport } from "playwright-core";
import { CdpBrowserProxy, type PageDebugger, type ProxyPage } from "../electron/src/cdpproxy.ts";
import type { CdpMessage } from "../src/shared/electron.ts";
import { eventually } from "./helpers.ts";

/** webContents.debugger, played by a flattened session on a page of a real Chrome */
class ChromePageDebugger extends EventEmitter implements PageDebugger {
  private ws: WebSocket;
  private pageSession = "";
  private nextId = 1;
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (e: Error) => void }>();

  private constructor(ws: WebSocket) {
    super();
    this.ws = ws;
    ws.addEventListener("message", event => {
      const msg = JSON.parse(String(event.data)) as CdpMessage;
      if (msg.id !== undefined) {
        const waiter = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error)
          waiter?.reject(new Error(msg.error.message));
        else
          waiter?.resolve(msg.result);
      } else if (msg.sessionId === this.pageSession)
        this.emit("message", {}, msg.method, msg.params, undefined);
      else if (msg.sessionId)
        this.emit("message", {}, msg.method, msg.params, msg.sessionId);
      else if (msg.method === "Target.detachedFromTarget" && msg.params?.sessionId === this.pageSession)
        this.emit("detach", {}, "target closed");
    });
  }

  static async attach(wsUrl: string, targetId: string) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", reject);
    });
    const page = new ChromePageDebugger(ws);
    page.pageSession = (await page.raw("Target.attachToTarget", { targetId, flatten: true }) as { sessionId: string }).sessionId;
    return page;
  }

  private raw(method: string, params: object, sessionId?: string) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise<unknown>((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  sendCommand(method: string, params: object = {}, sessionId?: string) {
    return this.raw(method, params, sessionId || this.pageSession);
  }

  close() {
    this.ws.close();
  }
}

const site = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  if (req.url === "/frame")
    res.end(`<title>Frame</title><button onclick="this.textContent='Framed click'">In the frame</button>`);
  else if (req.url === "/second")
    res.end(`<title>Second</title><h1>Second page</h1>`);
  else
    res.end(`<title>Proxy page</title><h1>Hello</h1>
<button onclick="document.title = confirm('Sure?') ? 'Confirmed' : 'Cancelled'">Ask</button>
<iframe src="${req.headers["x-frame-src"] ?? ""}" width="300" height="100"></iframe>`);
});

let siteUrl = "";
let chrome: BrowserContext | null = null;
let profile = "";
let browserWsUrl = "";

before(async () => {
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  profile = mkdtempSync(path.join(os.tmpdir(), "hooivork-cdp-"));
  const options = { headless: true, args: ["--remote-debugging-port=0", "--site-per-process"] };
  try {
    chrome = process.env.HOOIVORK_BROWSER
      ? await chromium.launchPersistentContext(profile, { ...options, executablePath: process.env.HOOIVORK_BROWSER })
      : await chromium.launchPersistentContext(profile, { ...options, channel: "chrome" }).catch(() => chromium.launchPersistentContext(profile, options));
    const [port, wsPath] = readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").trim().split("\n");
    browserWsUrl = `ws://127.0.0.1:${port}${wsPath}`;
  } catch (e) {
    console.log(`No browser, skipping: ${(e as Error).message.split("\n")[0]}`);
  }
});

after(async () => {
  await chrome?.close().catch(() => { });
  site.close();
  rmSync(profile, { recursive: true, force: true });
});

test("Playwright drives a page through the proxy as if it were a browser", async t => {
  if (!chrome)
    return t.skip("no browser");

  //The page, as Electron would have it: loaded before the debugger attaches
  const chromePage = chrome.pages()[0] ?? await chrome.newPage();
  await chromePage.goto(`${siteUrl}second`);
  chromePage.on("dialog", () => { }); //this connection would dismiss dialogs before the proxy's could answer them
  const targetId = (await (await chrome.newCDPSession(chromePage)).send("Target.getTargetInfo")).targetInfo.targetId;
  const pageDebugger = await ChromePageDebugger.attach(browserWsUrl, targetId);
  let closed = false;
  const proxyPage: ProxyPage = {
    debugger: pageDebugger,
    getURL: () => chromePage.url(),
    getTitle: () => "",
    getUserAgent: () => "Mozilla/5.0 Chrome/156.0.0.0 Electron/45.7.0",
    close: () => { //destroying a view detaches its debugger
      closed = true;
      setTimeout(() => proxy.pageGone(), 10);
    }
  };

  const transport: ConnectOverCDPTransport = {
    send: message => void proxy.handle(message as CdpMessage),
    close: () => transport.onclose?.()
  };
  const proxy = new CdpBrowserProxy(proxyPage, message => queueMicrotask(() => transport.onmessage?.(message)));
  const browser = await chromium.connectOverCDP(transport, { timeout: 10_000 });
  try {
    assert.equal(browser.version(), "156.0.0.0");
    assert.equal(browser.contexts().length, 1);
    const [page] = browser.contexts()[0].pages();
    assert.ok(page, "the view is the browser's one page");
    assert.equal(page.url(), `${siteUrl}second`);
    assert.equal(await page.title(), "Second");

    //Navigating, reading and acting, as the browser tools do
    await page.setExtraHTTPHeaders({ "x-frame-src": `http://localhost:${(site.address() as AddressInfo).port}/frame` });
    assert.equal((await page.goto(siteUrl))?.status(), 200);
    const snapshot = await page.ariaSnapshot({ mode: "ai" });
    const ref = /button "Ask" \[ref=((?:f\d+)?e\d+)\]/.exec(snapshot)?.[1];
    assert.ok(ref, snapshot);

    //A dialog reaches Playwright and is answered through the page
    page.once("dialog", dialog => void dialog.dismiss());
    await page.locator(`aria-ref=${ref}`).click();
    await eventually(async () => assert.equal(await page.title(), "Cancelled"));

    //A frame of another site runs in a process of its own: its session is the debugger's own
    const frame = page.frameLocator("iframe");
    await frame.getByRole("button", { name: "In the frame" }).click();
    await frame.getByRole("button", { name: "Framed click" }).waitFor({ timeout: 5000 });

    //A CDP session of our own on the page (the screencast and the browser tools use one) gets its events
    const cdp = await browser.contexts()[0].newCDPSession(page);
    const frames: string[] = [];
    cdp.on("Page.screencastFrame", params => {
      frames.push(params.data);
      void cdp.send("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => { });
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 50 });
    await page.evaluate(() => { document.body.style.background = "#fe8"; });
    await eventually(async () => assert.ok(frames.length > 0, "a screencast frame"));
    await cdp.send("Page.stopScreencast");
    assert.ok((await page.screenshot()).length > 1000);
    await cdp.detach();

    //What a view doesn't have
    await assert.rejects(browser.contexts()[0].newPage(), /one page/);

    //Closing the page goes to the view; the page going away closes Playwright's page
    const pageClosed = new Promise(resolve => page.once("close", resolve));
    await page.close();
    assert.ok(closed, "Target.closeTarget closes the view");
    await pageClosed;
  } finally {
    await browser.close().catch(() => { });
    pageDebugger.close();
  }
});
