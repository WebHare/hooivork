/* Tests for the conversation's browser (doc/browser.md): checking addresses and input, and, with a real Chrome or
   Chromium, Claude's browser tools and the screencast and input over the push server. The tests that need a browser
   are skipped when none can be started (set HOOIVORK_BROWSER to its path, or install Google Chrome) */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import type { ClientMessage, ServerMessage } from "../src/shared/protocol.ts";
import { isBrowserInput } from "../src/shared/browser.ts";
import { eventually } from "./helpers.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded

const { browsers, checkBrowserUrl } = await import("../src/server/browser.ts");
const { browserTools, allowedBrowserToolNames } = await import("../src/server/browsertools.ts");
const { allowedTools } = await import("../src/server/tools.ts");
const { ConversationRunner } = await import("../src/server/conversations.ts");
const { PushServer } = await import("../src/server/push.ts");

const workspaceId = "11111111-2222-3333-4444-555555555555";

//A site to browse: a form, a button that logs, and a page that fails
const site = createServer((req, res) => {
  if (req.url === "/missing") {
    res.writeHead(404, { "content-type": "text/html" });
    res.end("<title>Missing</title>Not here");
    return;
  }
  if (req.url === "/mobile") { //a page made for phones: without the meta viewport a mobile page lays out at 980 wide
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<meta name="viewport" content="width=device-width"><title>Mobile</title>Small`);
    return;
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(req.url?.startsWith("/submitted")
    ? `<title>Submitted</title><h1>Got ${new URL(req.url, "http://x").searchParams.get("q")}</h1>`
    : `<title>Test page</title><h1>Hello</h1>
<form action="/submitted"><input name="q" aria-label="Query" style="position:absolute;left:10px;top:100px;width:200px;height:30px"></form>
<button style="position:absolute;left:10px;top:200px;width:120px;height:40px" onclick="console.log('clicked'); document.title='Clicked'">Press me</button>
<div style="position:absolute;left:10px;top:260px" onmouseover="document.getElementById('tip').hidden=false">Hover me</div><div id="tip" hidden>Tooltip shown</div>
<button style="position:absolute;left:10px;top:320px" onclick="document.getElementById('answer').textContent=confirm('Sure?') ? 'yes' : 'no'">Ask</button><div id="answer" style="position:absolute;left:100px;top:320px"></div>
<div draggable="true" ondragstart="event.dataTransfer.setData('text', 'card')" style="position:absolute;left:10px;top:380px;width:60px;height:30px">Card</div>
<div ondragover="event.preventDefault()" ondrop="event.preventDefault(); this.textContent='Dropped ' + event.dataTransfer.getData('text')" style="position:absolute;left:200px;top:380px;width:120px;height:60px;border:1px solid">Drop zone</div>
<button style="position:absolute;left:10px;top:460px" onclick="setTimeout(() => document.getElementById('later').textContent = 'Arrived', 300)">Later</button><div id="later" style="position:absolute;left:100px;top:460px"></div>
<script>fetch('/missing')</script>`);
});
let siteUrl = "";

/** Whether a browser can be started here. Found out once, by starting one */
let canBrowse = false;
before(async () => {
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  try {
    await browsers.open(workspaceId, "probe");
    await browsers.close("probe");
    canBrowse = true;
  } catch (e) {
    console.log(`No browser, skipping the tests that need one: ${(e as Error).message.split("\n")[0]}`);
  }
});
after(async () => {
  await browsers.closeAll();
  site.close();
  rmSync(home, { recursive: true, force: true });
});

test("Only http: and https: addresses can be opened", () => {
  assert.equal(checkBrowserUrl("https://example.com/a"), "https://example.com/a");
  assert.equal(checkBrowserUrl("http://localhost:5173"), "http://localhost:5173/");
  assert.equal(checkBrowserUrl("example.com"), "https://example.com/", "without a scheme: https");
  assert.equal(checkBrowserUrl("about:blank"), "about:blank");
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "chrome://settings"])
    assert.throws(() => checkBrowserUrl(url), /Only http: and https:/, url);
});

test("Input from the Browser tab is checked field by field", () => {
  assert.equal(isBrowserInput({ kind: "mouse", type: "mousePressed", x: 1, y: 2, button: "left", clickCount: 1, modifiers: 0 }), true);
  assert.equal(isBrowserInput({ kind: "key", type: "keyDown", key: "a", code: "KeyA", keyCode: 65, text: "a", modifiers: 8 }), true);
  assert.equal(isBrowserInput({ kind: "text", text: "pasted" }), true);
  assert.equal(isBrowserInput({ kind: "wheel", x: 1, y: 2, deltaX: 0, deltaY: 100, modifiers: 0 }), true);
  assert.equal(isBrowserInput({ kind: "mouse", type: "mouseWheel", x: 1, y: 2, button: "left", clickCount: 1, modifiers: 0 }), false, "not a type the tab sends");
  assert.equal(isBrowserInput({ kind: "mouse", type: "mousePressed", x: "1", y: 2, button: "left", clickCount: 1, modifiers: 0 }), false);
  assert.equal(isBrowserInput({ kind: "key", type: "keyDown", key: "a", code: "KeyA", keyCode: 65, text: "too long", modifiers: 0 }), false);
  assert.equal(isBrowserInput({ kind: "evaluate", expression: "1" }), false);
  assert.equal(isBrowserInput(null), false);
});

test("Looking at and navigating the browser need no permission, acting in it does", () => {
  for (const name of allowedBrowserToolNames)
    assert.ok(allowedTools.has(`mcp__hooivork__${name}`), name);
  for (const name of ["browser_click", "browser_hover", "browser_drag", "browser_type", "browser_press", "browser_handle_dialog", "browser_evaluate"])
    assert.ok(!allowedTools.has(`mcp__hooivork__${name}`), name);
});

/** Call a browser tool of the conversation by name, as Claude would. Returns its text, or throws its error */
function toolsOf(convId: string) {
  const tools = new Map(browserTools(workspaceId, convId).map(t => [t.name, t]));
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await tools.get(name)!.handler(args as never, undefined);
    const textPart = result.content.find(part => part.type === "text");
    if (result.isError)
      throw new Error(textPart && "text" in textPart ? textPart.text : "error");
    return { text: textPart && "text" in textPart ? textPart.text : "", content: result.content };
  };
}

test("Claude opens, reads, uses and closes the conversation's browser", async t => {
  if (!canBrowse)
    return t.skip("no browser");
  const call = toolsOf("conv1");
  const states: Array<string | null> = [];
  const onState = (convId: string, state: { url: string } | null) => convId === "conv1" && states.push(state ? state.url : null);
  browsers.on("state", onState);
  t.after(() => browsers.off("state", onState));

  await assert.rejects(call("browser_snapshot"), /isn't open: call browser_open first/);
  assert.match((await call("browser_open", { url: siteUrl })).text, /Browser tab\.\nURL: .*\nTitle: Test page/);
  assert.equal(states[0], "about:blank", "opening is pushed before it navigates");
  assert.ok(states.includes(siteUrl));

  const snapshot = (await call("browser_snapshot")).text;
  assert.match(snapshot, /heading "Hello"/);
  /** The ref of an element in the latest snapshot, eg. ref("button", "Press me") */
  let latest = snapshot;
  const ref = (role: string, name: string) => {
    const match = latest.match(new RegExp(`${role} "${name}" \\[ref=((?:f\\d+)?e\\d+)\\]`));
    assert.ok(match, `${role} "${name}" in the snapshot:\n${latest}`);
    return match[1];
  };

  await call("browser_click", { ref: ref("button", "Press me"), element: "the Press me button" });
  assert.match((await call("browser_evaluate", { expression: "document.title" })).text, /"Clicked"/);
  assert.match((await call("browser_console")).text, /log: clicked/);
  await assert.rejects(call("browser_evaluate", { expression: "undefinedThing.x" }), /ReferenceError/);
  //A function body with return, also one that awaits
  assert.equal((await call("browser_evaluate", { expression: "const n = document.querySelectorAll('button').length;\nreturn n > 0;" })).text, "true");
  assert.equal((await call("browser_evaluate", { expression: "await new Promise(resolve => setTimeout(resolve, 1));\nreturn document.title;" })).text, '"Clicked"');

  assert.match((await call("browser_network", { failed_only: true })).text, /GET .*\/missing 404/);

  //Hover shows the tooltip
  latest = (await call("browser_snapshot")).text;
  assert.doesNotMatch(latest, /Tooltip shown/);
  await call("browser_hover", { selector: "text=Hover me" });
  assert.match((await call("browser_snapshot")).text, /Tooltip shown/);

  //Drag the card onto the drop zone
  await call("browser_drag", { from_selector: "text=Card", to_selector: "text=Drop zone" });
  assert.match((await call("browser_snapshot")).text, /Dropped card/);

  //A confirm waits for an answer: Claude sees it, and answers
  latest = (await call("browser_snapshot")).text;
  assert.match((await call("browser_click", { ref: ref("button", "Ask") })).text, /Open confirm dialog: "Sure\?"/);
  assert.equal(browsers.get("conv1")?.getState().dialog?.message, "Sure?", "the Browser tab shows it");
  await assert.rejects(call("browser_evaluate", { expression: "1" }), /waits for its dialog/);
  await call("browser_handle_dialog", { accept: false });
  assert.equal(browsers.get("conv1")?.getState().dialog, null);
  await assert.rejects(call("browser_handle_dialog", { accept: true }), /no dialog open/);
  assert.equal((await call("browser_evaluate", { expression: "document.getElementById('answer').textContent" })).text, '"no"', "the page got Cancel");

  //Waiting for text
  await call("browser_click", { selector: "text=Later" });
  await call("browser_wait_for", { text: "Arrived" });
  await assert.rejects(call("browser_wait_for", { text: "Never", timeout: 1 }), /Timeout/);

  latest = (await call("browser_snapshot")).text;
  await call("browser_type", { ref: ref("textbox", "Query"), text: "hay fork", submit: true });
  assert.match((await call("browser_snapshot")).text, /Got hay fork/);
  await call("browser_navigate", { type: "back" });
  assert.match((await call("browser_snapshot")).text, /heading "Hello"/);
  await assert.rejects(call("browser_click", { element: "nothing" }), /Give the ref/);

  assert.match((await call("browser_navigate", { url: `${siteUrl}missing` })).text, /^HTTP 404/);
  await assert.rejects(call("browser_navigate", { url: "file:///etc/passwd" }), /Only http: and https:/);

  const shot = await call("browser_screenshot");
  assert.ok(shot.content.some(part => part.type === "image" && "data" in part && part.data.length > 100));

  await call("browser_close");
  assert.equal(browsers.get("conv1"), undefined);
  assert.equal(states.at(-1), null, "closing is pushed");
  //Opened again without an address, it goes back to where it was
  assert.match((await call("browser_open")).text, /missing/);
  await call("browser_close");
});

test("Opening again where the browser was still opens once that page is gone; closing waits for a browser that starts", async t => {
  if (!canBrowse)
    return t.skip("no browser");
  const call = toolsOf("conv3");
  const gone = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<title>Soon gone</title>"));
  await new Promise<void>(resolve => gone.listen(0, "127.0.0.1", resolve));
  const goneUrl = `http://127.0.0.1:${(gone.address() as AddressInfo).port}/`;
  assert.match((await call("browser_open", { url: goneUrl })).text, /Soon gone/);
  await call("browser_close");
  await new Promise(resolve => gone.close(resolve));

  assert.match((await call("browser_open")).text, /Browser tab/, "it opens, and says where it is");
  assert.ok(browsers.get("conv3"));
  //An address that was asked for and doesn't load is an error
  await assert.rejects(call("browser_navigate", { url: goneUrl }), /net::ERR_/);
  await call("browser_close");

  //Closed while it starts: it doesn't show up afterwards
  const opening = call("browser_open", { url: siteUrl }).catch(() => { }); //closing aborts its navigation
  await browsers.close("conv3");
  assert.equal(browsers.get("conv3"), undefined);
  await opening;
  assert.equal(browsers.get("conv3"), undefined);
});

/** A browser's WebSocket, as far as the push server uses it */
class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  sent: ServerMessage[] = [];
  send(data: string) {
    this.sent.push(JSON.parse(data) as ServerMessage);
  }
  terminate() {
    this.readyState = 3;
    this.emit("close");
  }
  receive(msg: ClientMessage) {
    this.emit("message", Buffer.from(JSON.stringify(msg)));
  }
}

test("The Browser tab gets the screencast, also once the browser opens, and its input reaches the page", async t => {
  if (!canBrowse)
    return t.skip("no browser");
  const push = new PushServer({ conversations: new ConversationRunner({ query: (() => { throw new Error("no Claude here"); }) as never }) });
  const tab = new FakeSocket;
  push.add(tab as never);
  t.after(() => tab.terminate());

  //Watching before the browser is open: the frames start once Claude opens it
  tab.receive({ type: "browser.watch", convId: "conv2", width: 640, height: 480 });
  const browser = await browsers.open(workspaceId, "conv2", siteUrl);
  await eventually(async () => assert.ok(tab.sent.some(msg => msg.type === "browser.state" && msg.convId === "conv2" && msg.state)));
  await eventually(async () => {
    const frame = tab.sent.find(msg => msg.type === "browser.frame");
    assert.ok(frame && frame.type === "browser.frame");
    assert.equal(frame.frame.width, 640, "the page has the tab's size");
  }, 10_000);

  //A click on the button (left 10, top 200 in the page) through the push server
  for (const type of ["mousePressed", "mouseReleased"] as const)
    tab.receive({ type: "browser.input", convId: "conv2", input: { kind: "mouse", type, x: 30, y: 210, button: "left", clickCount: 1, modifiers: 0 } });
  await eventually(async () => assert.equal(await browser.page.title(), "Clicked"), 5000);
  //Invalid input is ignored
  tab.receive({ type: "browser.input", convId: "conv2", input: { kind: "evaluate", expression: "document.title='Hacked'" } as never });

  //Typing and pasting into the field
  await browser.page.focus("input");
  tab.receive({ type: "browser.input", convId: "conv2", input: { kind: "key", type: "keyDown", key: "h", code: "KeyH", keyCode: 72, text: "h", modifiers: 0 } });
  tab.receive({ type: "browser.input", convId: "conv2", input: { kind: "key", type: "keyUp", key: "h", code: "KeyH", keyCode: 72, text: "", modifiers: 0 } });
  tab.receive({ type: "browser.input", convId: "conv2", input: { kind: "text", text: "ay" } });
  await eventually(async () => assert.equal(await browser.page.inputValue("input"), "hay"), 5000);
  assert.equal(await browser.page.title(), "Clicked");

  //Closing stops it
  tab.sent = [];
  await browsers.close("conv2");
  assert.ok(tab.sent.some(msg => msg.type === "browser.state" && msg.convId === "conv2" && msg.state === null));
});

test("browser_emulate sets a device's size, pixel ratio, touch, User-Agent and color scheme, over the tab's size, until reset", async t => {
  if (!canBrowse)
    return t.skip("no browser");
  const call = toolsOf("conv3");
  t.after(() => browsers.close("conv3"));
  await call("browser_open", { url: siteUrl });
  const browser = browsers.get("conv3")!;
  await browser.setSize(1000, 700);
  const page = async () => JSON.parse((await call("browser_evaluate", {
    expression: "({ width: innerWidth, height: innerHeight, ratio: devicePixelRatio, touch: navigator.maxTouchPoints, agent: navigator.userAgent, dark: matchMedia('(prefers-color-scheme: dark)').matches })"
  })).text) as { width: number; height: number; ratio: number; touch: number; agent: string; dark: boolean };
  const own = await page();
  assert.deepEqual({ width: own.width, height: own.height }, { width: 1000, height: 700 }, "the tab's size");

  await assert.rejects(call("browser_emulate", {}), /Say what to emulate/);
  assert.match((await call("browser_emulate", { width: 800, height: 600 })).text, /Emulating: 800×600\. The page is 800×600/);
  assert.deepEqual({ width: (await page()).width, height: (await page()).height }, { width: 800, height: 600 });
  await browser.setSize(1200, 900);
  assert.equal((await page()).width, 800, "the Browser tab's size doesn't count while emulating a size");
  assert.deepEqual(browser.getState().emulation, { width: 800, height: 600, deviceScaleFactor: null, mobile: false, touch: false, userAgent: "", colorScheme: "" });

  //A phone: also after navigating, and after a screenshot (Playwright's resets the pixel ratio)
  await call("browser_emulate", { width: 390, height: 844, device_scale_factor: 3, mobile: true, user_agent: "TestPhone/1.0", color_scheme: "dark" });
  await call("browser_navigate", { url: `${siteUrl}mobile` });
  await call("browser_screenshot");
  assert.deepEqual(await page(), { width: 390, height: 844, ratio: 3, touch: 5, agent: "TestPhone/1.0", dark: true });
  assert.equal(browser.getState().width, 390, "the Browser tab gets the emulated size");

  //Reset: the tab's size (as it asked for meanwhile) and the browser's own settings again
  assert.match((await call("browser_emulate", { reset: true })).text, /Stopped emulating/);
  await call("browser_navigate", { type: "reload" });
  assert.deepEqual(await page(), { ...own, width: 1200, height: 900 });
  assert.equal(browser.getState().emulation, null);
});

test("A browser closes by itself when its conversation's prompt cache expires, unless a turn runs or someone looks", async t => {
  if (!canBrowse)
    return t.skip("no browser");
  const { shortestCacheLifetime } = await import("../src/server/browser.ts");
  let expiry: number | null = Date.now() + 60_000;
  let running = false;
  let gone = false;
  let lookups = 0;
  browsers.setExpiryPolicy({
    promptCacheExpiry: async () => {
      lookups++;
      if (gone)
        throw new Error("No conversation");
      return expiry;
    },
    isRunning: () => running
  });
  t.after(() => browsers.setExpiryPolicy(null));
  const now = Date.now();

  await browsers.open(workspaceId, "expiring", siteUrl);
  await browsers.closeExpired(now);
  assert.ok(browsers.get("expiring"), "open while its cache is warm");
  await browsers.closeExpired(now + 30_000);
  assert.equal(lookups, 1, "the expiry is only looked up again once it has passed");

  running = true;
  await browsers.closeExpired(now + 61_000);
  assert.ok(browsers.get("expiring"), "open while a turn runs");
  running = false;

  const stop = browsers.get("expiring")!.watch(() => { });
  await browsers.closeExpired(now + 61_000);
  assert.ok(browsers.get("expiring"), "open while a Browser tab shows it");
  stop();

  expiry = now + 120_000; //a turn ended in between: the cache was used again
  await browsers.closeExpired(now + 61_000);
  assert.ok(browsers.get("expiring"), "a later expiry keeps it open");
  await browsers.closeExpired(now + 121_000);
  assert.equal(browsers.get("expiring"), undefined, "closed once the cache expired");

  //Without a response yet: as if the cache was written at its last use, with the shortest lifetime
  expiry = null;
  await browsers.open(workspaceId, "expiring", siteUrl);
  const lastUsed = browsers.get("expiring")!.lastUsed;
  await browsers.closeExpired(lastUsed + shortestCacheLifetime - 1000);
  assert.ok(browsers.get("expiring"));
  await browsers.closeExpired(lastUsed + shortestCacheLifetime);
  assert.equal(browsers.get("expiring"), undefined);

  //The conversation is gone
  gone = true;
  await browsers.open(workspaceId, "expiring", siteUrl);
  await browsers.closeExpired(Date.now());
  assert.equal(browsers.get("expiring"), undefined);
});
