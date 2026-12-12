/* Spike: can Hooivork show a conversation's web page natively in Electron (a WebContentsView) and at the same time
   screencast it to browsers and let Claude drive it over CDP, also while the view isn't shown?

   This is not part of Hooivork. It runs a fixed series of checks and prints a report. See README.md.

   The questions, per state of the view:
   - does Page.startScreencast keep sending frames
   - does Page.captureScreenshot (CDP) and webContents.capturePage (Electron) return a real image
   - do timers and requestAnimationFrame keep running in the page
   - does CDP input (Input.dispatchMouseEvent) reach the page
   and: does webContents.debugger keep working while DevTools is open on the same page */

import { app, BaseWindow, WebContentsView } from "electron";
import { createServer } from "node:http";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const measureMs = Number(process.env.SPIKE_MEASURE_MS ?? 3000);
const outDir = process.env.SPIKE_OUT ?? join(import.meta.dirname, "out");
const keepOpen = process.argv.includes("--keep-open");

const testPage = `<!DOCTYPE html>
<html><head><title>Spike page</title><style>
  body { font: 16px system-ui; margin: 20px; background: #fffbe6 }
  button { position: absolute; left: 40px; top: 120px; width: 200px; height: 60px; font-size: 20px }
</style></head><body>
<h1>Conversation page</h1>
<div>timer ticks: <span id="tickCount">0</span>, animation frames: <span id="frameCount">0</span>, clicks: <span id="clickCount">0</span></div>
<button id="btn">Click me</button>
<canvas id="c" width="300" height="60" style="position:absolute; left:40px; top:200px; border:1px solid #888"></canvas>
<script>
  window.spike = { ticks: 0, frames: 0, clicks: 0 };
  setInterval(() => { spike.ticks++; tickCount.textContent = spike.ticks; console.log("tick " + spike.ticks); }, 100);
  const ctx = c.getContext("2d");
  (function frame(t) {
    spike.frames++; frameCount.textContent = spike.frames;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 300, 60);
    ctx.fillStyle = "#c33"; ctx.fillRect((t / 5) % 280, 20, 20, 20);
    requestAnimationFrame(frame);
  })(0);
  btn.addEventListener("click", () => { spike.clicks++; clickCount.textContent = spike.clicks; });
</script></body></html>`;

/** Progress, to stderr, or with SPIKE_LOG to that file (written at once, so it survives a kill) */
function log(text) {
  if (process.env.SPIKE_LOG)
    appendFileSync(process.env.SPIKE_LOG, text + "\n");
  else
    console.error(text);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function serveTestPage() {
  return new Promise(resolve => {
    const server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(testPage);
    });
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}/`));
  });
}

/** A conversation's page: a WebContentsView with its own session, and a CDP session on it */
class ConversationPage {
  constructor(convId) {
    this.view = new WebContentsView({
      webPreferences: {
        partition: `persist:conv-${convId}`,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    });
    this.contents = this.view.webContents;
    this.listeners = new Map();
    this.contents.debugger.on("detach", (_event, reason) => log(`debugger detached: ${reason}`));
    this.contents.debugger.on("message", (_event, method, params) => {
      for (const listener of this.listeners.get(method) ?? [])
        listener(params);
    });
  }
  /** Attach to the page. Only once something is loaded in it: CDP commands sent to a view that never navigated hang */
  async attach() {
    this.contents.debugger.attach("1.3");
    await this.send("Runtime.enable");
    await this.send("Page.enable");
  }
  send(method, params = {}) {
    return this.contents.debugger.sendCommand(method, params);
  }
  on(method, listener) {
    if (!this.listeners.has(method))
      this.listeners.set(method, new Set());
    this.listeners.get(method).add(listener);
    return () => this.listeners.get(method).delete(listener);
  }
}

/** CDP commands on a page that doesn't run can hang: give up after a while */
function withTimeout(promise, ms, what) {
  return Promise.race([promise, sleep(ms).then(() => { throw new Error(`${what} timed out`); })]);
}

async function pageCounters(page) {
  const { result } = await withTimeout(page.send("Runtime.evaluate", { expression: "JSON.stringify(window.spike)", returnByValue: true }), 5000, "Runtime.evaluate");
  return JSON.parse(result.value);
}

/** Measure one state of the view. Returns a row of the report */
async function measure(page, label) {
  log(`measuring ${label}`);
  const row = { state: label };
  const before = await pageCounters(page);

  //Screencast: count frames, acking each one (without an ack Chromium stops sending)
  let frames = 0, lastFrame = null;
  const off = page.on("Page.screencastFrame", params => {
    frames++;
    lastFrame = params;
    page.send("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
  });
  let consoleMessages = 0;
  const offConsole = page.on("Runtime.consoleAPICalled", () => consoleMessages++);
  await page.send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 800, maxHeight: 600, everyNthFrame: 1 });

  //Input over CDP while measuring: a click on the button (at 140,150 in the page)
  await sleep(measureMs / 2);
  for (const type of ["mousePressed", "mouseReleased"])
    await page.send("Input.dispatchMouseEvent", { type, x: 140, y: 150, button: "left", clickCount: 1 });
  await sleep(measureMs / 2);

  await page.send("Page.stopScreencast");
  off();
  offConsole();
  const after = await pageCounters(page);

  const seconds = measureMs / 1000;
  row.screencastFps = +(frames / seconds).toFixed(1);
  row.timerTicksPerSec = +((after.ticks - before.ticks) / seconds).toFixed(1);
  row.rafPerSec = +((after.frames - before.frames) / seconds).toFixed(1);
  row.consolePerSec = +(consoleMessages / seconds).toFixed(1);
  row.cdpClickArrived = after.clicks > before.clicks;
  if (lastFrame)
    writeFileSync(join(outDir, `${label}-screencast.jpg`), Buffer.from(lastFrame.data, "base64"));

  //CDP screenshot, with a timeout: a page that doesn't paint can leave it hanging
  const shot = await Promise.race([
    page.send("Page.captureScreenshot", { format: "png" }).then(r => Buffer.from(r.data, "base64")),
    sleep(5000).then(() => null)
  ]).catch(e => e);
  row.cdpScreenshot = shot instanceof Error ? `error: ${shot.message}` : shot ? `${shot.length} bytes` : "timed out";
  if (Buffer.isBuffer(shot))
    writeFileSync(join(outDir, `${label}-cdp.png`), shot);

  //Electron's own capture
  const image = await Promise.race([page.contents.capturePage(), sleep(5000).then(() => null)]).catch(e => e);
  if (image instanceof Error)
    row.capturePage = `error: ${image.message}`;
  else if (!image)
    row.capturePage = "timed out";
  else {
    const size = image.getSize();
    row.capturePage = image.isEmpty() ? "empty" : `${size.width}x${size.height}`;
    if (!image.isEmpty())
      writeFileSync(join(outDir, `${label}-capturepage.png`), image.toPNG());
  }
  return row;
}

async function run() {
  mkdirSync(outDir, { recursive: true });
  const url = await serveTestPage();

  //The window stands in for Hooivork's UI; the view is the conversation's page placed over its Browser tab
  const win = new BaseWindow({ width: 1000, height: 700, title: "Hooivork webview spike" });
  const ui = new WebContentsView();
  win.contentView.addChildView(ui);
  ui.setBounds({ x: 0, y: 0, width: 1000, height: 700 });
  await ui.webContents.loadURL("data:text/html,<body style='font:20px system-ui;background:%23223;color:white'>Hooivork UI (stand-in)</body>");

  const page = new ConversationPage("spike");
  const placed = { x: 200, y: 50, width: 780, height: 600 };
  page.view.setBounds(placed);
  win.contentView.addChildView(page.view);
  log("loading the conversation's page");
  await page.contents.loadURL(url);
  await page.attach();
  await sleep(500);

  const rows = [];
  const environment = {
    platform: process.platform,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    measureMs
  };

  //1. Shown in the window: the baseline
  rows.push(await measure(page, "1-shown"));

  //2. Removed from the window: another conversation is selected. The page must keep working for Claude and viewers
  win.contentView.removeChildView(page.view);
  await sleep(300);
  rows.push(await measure(page, "2-detached"));

  //3. In the window but off-screen: the fallback if detached views stop painting
  page.view.setBounds({ x: -5000, y: 0, width: placed.width, height: placed.height });
  win.contentView.addChildView(page.view);
  await sleep(300);
  rows.push(await measure(page, "3-offscreen"));

  //4. Detached, with webContents.invalidate() every 100ms (forces paints) as a second fallback
  win.contentView.removeChildView(page.view);
  page.view.setBounds(placed);
  const invalidator = setInterval(() => page.contents.invalidate(), 100);
  await sleep(300);
  rows.push(await measure(page, "4-detached-invalidate"));
  clearInterval(invalidator);

  //5. Shown, but the window minimized (or hidden to the tray)
  win.contentView.addChildView(page.view);
  win.minimize();
  await sleep(500);
  rows.push(await measure(page, "5-window-minimized"));
  win.restore();
  win.hide();
  await sleep(500);
  rows.push(await measure(page, "6-window-hidden"));
  win.show();
  await sleep(500);

  log("DevTools");
  //7. DevTools open on the same page while the debugger is attached
  const devtools = {};
  page.contents.openDevTools({ mode: "detach" });
  await sleep(2000);
  devtools.opened = page.contents.isDevToolsOpened();
  try {
    devtools.counters = await pageCounters(page);
    devtools.debuggerWorksWithDevToolsOpen = true;
  } catch (e) {
    devtools.debuggerWorksWithDevToolsOpen = `error: ${e.message}`;
  }
  //And the other way round: attach a second time (eg. after the backend restarted) while DevTools is open
  page.contents.debugger.detach();
  try {
    page.contents.debugger.attach("1.3");
    await page.send("Runtime.evaluate", { expression: "1+1" });
    devtools.reattachWithDevToolsOpen = true;
  } catch (e) {
    devtools.reattachWithDevToolsOpen = `error: ${e.message}`;
  }
  page.contents.closeDevTools();

  const report = { environment, rows, devtools };
  writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(environment));
  console.table(rows);
  console.log("DevTools:", devtools);
  console.log(`Images and report.json in ${outDir}`);

  if (!keepOpen)
    app.quit();
}

app.whenReady().then(run).catch(e => {
  console.error(e);
  app.exit(1);
});
