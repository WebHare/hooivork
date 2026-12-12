/* Claude's tools for the conversation's browser (browser.ts, see doc/browser.md). They all work on the one page of
   this conversation, which the user sees in the conversation's Browser tab. browser_open opens that tab; the other
   tools need it open.

   The set follows what Chrome DevTools MCP and VS Code's integrated browser tools both offer (see "Claude's browser
   tools" in doc/browser.md): open and navigate, a snapshot of the accessibility tree with element refs to act on,
   a screenshot, click, hover, drag, type and press keys, dialogs, waiting for text, JavaScript, the console and the
   network requests. And emulating a device (size, pixel ratio, mobile, touch, User-Agent, color scheme), as both
   offer too.

   Looking (snapshot, screenshot, console, network, waiting), emulating and opening, navigating and closing are allowed without
   asking (see allowedBrowserToolNames). Acting on the page (click, hover, drag, type, press, dialogs, evaluate) goes
   through the permission mode like any other tool: it can submit forms, buy things or change data as the user, since
   it runs with their logins in that browser.

   Only browser_open is always loaded: the others are deferred behind ToolSearch until Claude needs them, so
   conversations that never use a browser don't carry their descriptions. */

import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { Locator, Request } from "playwright-core";
import { z } from "zod";
import { browserSizeRange, describeEmulation } from "../shared/browser.ts";
import { browsers, type ConversationBrowser } from "./browser.ts";

/** How much text a tool returns at most, so a big page doesn't fill Claude's context */
const maxText = 40_000;
/** How long an action waits for its element */
const actionTimeout = 10_000;

/** The browser tools that never need permission (see the top of this file) */
export const allowedBrowserToolNames = ["browser_open", "browser_navigate", "browser_snapshot", "browser_screenshot", "browser_wait_for", "browser_console", "browser_network", "browser_emulate", "browser_close"];

export const browserInstructions = `This conversation has a browser of its own: a real Chrome page that the user sees in the conversation's Browser tab, and can use there too. When the user asks you to open, look at, test or debug a web page or app (eg. the site you are working on, on localhost), call browser_open with its address: that opens the Browser tab for the user. Then use the other browser_ tools on that same page: browser_snapshot to read it (the accessibility tree with a ref for each element, cheaper than a screenshot), and the refs from the latest snapshot to act on elements with browser_click, browser_hover, browser_drag and browser_type. browser_press presses keys, browser_wait_for waits for text, browser_handle_dialog answers an alert, confirm or prompt, browser_screenshot shows the page, browser_console and browser_network give the developer tools' console and network requests, browser_evaluate runs JavaScript in it, and browser_emulate emulates a device or window size (eg. a phone, or 800x600) until it is reset. The browser keeps its cookies and logins between uses. Don't use it unless the user asked for a browser or a page, and prefer show_page only for a page the user should work in without you.`;

function text(value: string) {
  const trimmed = value.length > maxText ? `${value.slice(0, maxText)}\n… (cut off: ${value.length - maxText} more characters)` : value;
  return { content: [{ type: "text" as const, text: trimmed }] };
}

function failure(e: unknown) {
  return { content: [{ type: "text" as const, text: (e as Error).message }], isError: true };
}

/** How an element is found: by a ref from browser_snapshot, or a Playwright selector */
const elementShape = {
  ref: z.string().optional().describe("The element's ref from the latest browser_snapshot, eg. e12"),
  selector: z.string().optional().describe("Or a Playwright selector, when there is no ref: CSS (eg. '#save'), text ('text=Save') or role ('role=button[name=\"Save\"]')"),
  element: z.string().optional().describe("What the element is, for the user (eg. 'the Save button')")
};

function locate(browser: ConversationBrowser, { ref, selector }: { ref?: string; selector?: string }, what = "the element"): Locator {
  if (ref?.trim())
    return browser.page.locator(`aria-ref=${ref.trim()}`);
  if (selector?.trim())
    return browser.page.locator(selector.trim());
  throw new Error(`Give the ref (from browser_snapshot) or a selector of ${what}`);
}

/** The page's state for a tool's result: its address and title, and an open dialog */
async function describe(browser: ConversationBrowser) {
  const dialog = browser.getDialog();
  //While a dialog is open the page can't answer, so use the last known title
  const title = dialog ? browser.getTitle() : await browser.page.title().catch(() => browser.getTitle());
  return [
    `URL: ${browser.page.url()}`,
    `Title: ${title}`,
    ...(dialog ? [`Open ${dialog.type} dialog: "${dialog.message}". The page waits until it is answered: use browser_handle_dialog.`] : [])
  ].join("\n");
}

/** Runs an action, and waits a moment for a navigation it started (eg. a link, or a form sent with Enter) to load,
    without waiting long for slow pages. Stops waiting when a dialog opens. */
async function settle<T>(browser: ConversationBrowser, action: () => Promise<T>): Promise<T | void> {
  const page = browser.page;
  let navigating = false, loaded = false;
  const onRequest = (request: Request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      navigating = true;
      loaded = false;
    }
  };
  const onLoad = () => { loaded = true; };
  page.on("request", onRequest);
  page.on("load", onLoad);
  try {
    const result = await browser.untilDialog(action());
    await new Promise(resolve => setTimeout(resolve, 100)); //a navigation may start just after the action
    if (navigating && !loaded && !browser.getDialog())
      await page.waitForEvent("load", { timeout: 3000 }).catch(() => { });
    return result;
  } finally {
    page.off("request", onRequest);
    page.off("load", onLoad);
  }
}

/** The browser tools of conversation `convId` in workspace `workspaceId` */
export function browserTools(workspaceId: string, convId: string) {
  /** The conversation's open browser, or an error that tells Claude to open it */
  function getBrowser(): ConversationBrowser {
    const browser = browsers.get(convId);
    if (!browser)
      throw new Error("The browser isn't open: call browser_open first.");
    browser.touch();
    return browser;
  }

  /** A tool that acts on the open browser and reports the page's state afterwards */
  function act(run: (browser: ConversationBrowser) => Promise<string | void>) {
    return async () => {
      try {
        const browser = getBrowser();
        const said = await settle(browser, () => run(browser));
        return text(`${said ? `${said}\n` : ""}${await describe(browser)}`);
      } catch (e) {
        return failure(e);
      }
    };
  }

  return [
    tool("browser_open",
      "Open this conversation's browser in its Browser tab, which the user sees, at an address. Without an address it opens where it was. Use when the user asks for a browser or to open, look at, test or debug a web page.",
      {
        url: z.string().optional().describe("The address, http: or https: (eg. http://localhost:5173/)")
      },
      async ({ url }) => {
        try {
          const browser = await browsers.open(workspaceId, convId, url?.trim() || undefined);
          return text(`The browser is open in the Browser tab.\n${await describe(browser)}`);
        } catch (e) {
          return failure(e);
        }
      },
      { alwaysLoad: true }),
    tool("browser_navigate",
      "Go to an address in this conversation's browser, or back, forward or reload.",
      {
        type: z.enum(["url", "back", "forward", "reload"]).optional().describe("Default url"),
        url: z.string().optional().describe("The address to go to, for type url")
      },
      ({ type = "url", url }) => act(async browser => {
        if (type === "back")
          await browser.goBack();
        else if (type === "forward")
          await browser.goForward();
        else if (type === "reload")
          await browser.reload();
        else if (url?.trim()) {
          const response = await browser.navigate(url);
          if (response && !response.ok())
            return `HTTP ${response.status()}`;
        } else
          throw new Error("Give the address");
      })()),
    tool("browser_snapshot",
      "Read the page in this conversation's browser: its accessibility tree in YAML (roles, names, text, links), with a ref for each element to act on (eg. [ref=e12], or f1e3 in a frame). Cheaper than a screenshot. Take a new one after the page changed: refs are only valid for the latest snapshot.",
      {
        selector: z.string().optional().describe("Only this part of the page (a Playwright selector). Default the whole page")
      },
      async ({ selector }) => {
        try {
          const browser = getBrowser();
          if (browser.getDialog())
            return text(await describe(browser));
          const snapshot = selector?.trim()
            ? await browser.page.locator(selector).first().ariaSnapshot({ mode: "ai", timeout: actionTimeout })
            : await browser.page.ariaSnapshot({ mode: "ai", timeout: actionTimeout });
          return text(`${await describe(browser)}\n\n${snapshot}`);
        } catch (e) {
          return failure(e);
        }
      },
      { annotations: { readOnlyHint: true } }),
    tool("browser_screenshot",
      "See the page in this conversation's browser: a screenshot of what is in view, of the full page, or of one element. You can't act on what you see in it: use browser_snapshot for refs.",
      {
        ...elementShape,
        full_page: z.boolean().optional().describe("The whole page instead of what is in view")
      },
      async ({ ref, selector, full_page }) => {
        try {
          const browser = getBrowser();
          const data = ref || selector
            ? await browser.screenshot(() => locate(browser, { ref, selector }).screenshot({ type: "png", timeout: 15_000 }))
            : await browser.screenshot(page => page.screenshot({ type: "png", fullPage: full_page === true, timeout: 15_000 }));
          return { content: [{ type: "image" as const, data: data.toString("base64"), mimeType: "image/png" }, { type: "text" as const, text: await describe(browser) }] };
        } catch (e) {
          return failure(e);
        }
      },
      { annotations: { readOnlyHint: true } }),
    tool("browser_click",
      "Click an element in this conversation's browser (by ref from browser_snapshot, or selector), or a point of the page.",
      {
        ...elementShape,
        x: z.number().optional().describe("Or the x coordinate in the page (CSS pixels, as in browser_screenshot)"),
        y: z.number().optional().describe("And the y coordinate"),
        double: z.boolean().optional().describe("Double-click"),
        button: z.enum(["left", "right", "middle"]).optional()
      },
      ({ ref, selector, x, y, double, button }) => act(async browser => {
        const options = { button: button ?? "left", clickCount: double ? 2 : 1 } as const;
        if (!ref && !selector && x !== undefined && y !== undefined)
          await browser.page.mouse.click(x, y, options);
        else
          await locate(browser, { ref, selector }).click({ ...options, timeout: actionTimeout });
        return "Clicked.";
      })()),
    tool("browser_hover",
      "Move the mouse over an element in this conversation's browser, eg. to open a menu or show a tooltip.",
      elementShape,
      ({ ref, selector }) => act(async browser => {
        await locate(browser, { ref, selector }).hover({ timeout: actionTimeout });
        return "Hovering.";
      })()),
    tool("browser_drag",
      "Drag an element onto another in this conversation's browser.",
      {
        from_ref: z.string().optional().describe("The ref of the element to drag"),
        from_selector: z.string().optional().describe("Or its selector"),
        to_ref: z.string().optional().describe("The ref of the element to drop it on"),
        to_selector: z.string().optional().describe("Or its selector")
      },
      ({ from_ref, from_selector, to_ref, to_selector }) => act(async browser => {
        await locate(browser, { ref: from_ref, selector: from_selector }, "the element to drag")
          .dragTo(locate(browser, { ref: to_ref, selector: to_selector }, "the element to drop on"), { timeout: actionTimeout });
        return "Dragged.";
      })()),
    tool("browser_type",
      "Type text into a field in this conversation's browser: replaces the field's value. Without a ref or selector it types at the focus.",
      {
        ...elementShape,
        text: z.string().describe("The text"),
        submit: z.boolean().optional().describe("Press Enter afterwards")
      },
      ({ ref, selector, text: value, submit }) => act(async browser => {
        if (ref || selector)
          await locate(browser, { ref, selector }).fill(value, { timeout: actionTimeout });
        else
          await browser.page.keyboard.insertText(value);
        if (submit)
          await browser.page.keyboard.press("Enter");
        return "Typed.";
      })()),
    tool("browser_press",
      "Press a key or key combination in this conversation's browser, eg. Enter, Escape, ArrowDown, Control+a.",
      {
        key: z.string().describe("The key, as Playwright names it (eg. Enter, Tab, Shift+Tab, Meta+k)")
      },
      ({ key }) => act(async browser => {
        await browser.page.keyboard.press(key);
        return `Pressed ${key}.`;
      })()),
    tool("browser_handle_dialog",
      "Answer the alert, confirm or prompt dialog that is open in this conversation's browser. The page waits until it is answered.",
      {
        accept: z.boolean().describe("true: OK. false: Cancel"),
        prompt_text: z.string().optional().describe("The text to enter, for a prompt")
      },
      ({ accept, prompt_text }) => act(async browser => {
        await browser.handleDialog(accept, prompt_text);
        return accept ? "Accepted the dialog." : "Dismissed the dialog.";
      })()),
    tool("browser_wait_for",
      "Wait until a text appears (or disappears) in this conversation's browser, or for a number of seconds.",
      {
        text: z.string().optional().describe("Wait until this text is visible"),
        text_gone: z.string().optional().describe("Wait until this text is no longer visible"),
        seconds: z.number().optional().describe("Or just wait this long (at most 30)"),
        timeout: z.number().optional().describe("How long to wait for the text, in seconds (default 10, at most 60)")
      },
      ({ text: shown, text_gone, seconds, timeout }) => act(async browser => {
        const ms = Math.min(60, Math.max(1, timeout ?? 10)) * 1000;
        if (shown)
          await browser.page.getByText(shown).first().waitFor({ state: "visible", timeout: ms });
        if (text_gone)
          await browser.page.getByText(text_gone).first().waitFor({ state: "hidden", timeout: ms });
        if (!shown && !text_gone) {
          if (seconds === undefined)
            throw new Error("Give a text or a number of seconds");
          await new Promise(resolve => setTimeout(resolve, Math.min(30, Math.max(0, seconds)) * 1000));
        }
        return "Done waiting.";
      })(),
      { annotations: { readOnlyHint: true } }),
    tool("browser_evaluate",
      "Run JavaScript in the page of this conversation's browser, as in the developer tools' console, and get its result as JSON. An expression, or a function body with return. Awaits a promise.",
      {
        expression: z.string().describe("eg. document.title, or [...document.querySelectorAll('a')].map(a => a.href)")
      },
      async ({ expression }) => {
        try {
          const browser = getBrowser();
          if (browser.getDialog())
            throw new Error(`The page waits for its dialog to be answered first.\n${await describe(browser)}`);
          type Evaluated = { result: { value?: unknown; description?: string; type: string }; exceptionDetails?: { exception?: { description?: string }; text: string } };
          //replMode: top-level await, and declarations (let/const) that can be declared again in the next call
          const evaluate = async (source: string, replMode: boolean) => await browser.cdp.send("Runtime.evaluate", { expression: source, awaitPromise: true, returnByValue: true, userGesture: true, replMode, timeout: 30_000 }) as Evaluated;
          let result = await evaluate(expression, true);
          /* A function body with return: a return isn't allowed at the top level, so run it as one (an async one, so
             it can await; not in replMode, which doesn't wait for the promise that the function returns) */
          if (/Illegal return statement/.test(result.exceptionDetails?.exception?.description ?? ""))
            result = await evaluate(`(async () => {\n${expression}\n})()`, false);
          if (result.exceptionDetails)
            throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
          const value = result.result.value !== undefined ? JSON.stringify(result.result.value, null, 2) : result.result.description ?? result.result.type;
          return text(value ?? "undefined");
        } catch (e) {
          return failure(e);
        }
      }),
    tool("browser_console",
      "The console messages of this conversation's browser: logs, warnings, errors, uncaught exceptions and dialogs, oldest first. The last 300 are kept.",
      {
        errors_only: z.boolean().optional().describe("Only errors, uncaught exceptions and dialogs"),
        clear: z.boolean().optional().describe("Clear the console and network logs afterwards, to see only what comes after")
      },
      async ({ errors_only, clear }) => {
        try {
          const browser = getBrowser();
          const entries = browser.getConsole().filter(entry => !errors_only || ["error", "pageerror", "dialog"].includes(entry.type));
          if (clear)
            browser.clearLogs();
          return text(entries.length ? entries.map(entry => `[${entry.time.slice(11, 23)}] ${entry.type}: ${entry.text}`).join("\n") : "No console messages.");
        } catch (e) {
          return failure(e);
        }
      },
      { annotations: { readOnlyHint: true } }),
    tool("browser_network",
      "The network requests of this conversation's browser, oldest first, with their status: the developer tools' network tab. The last 300 are kept.",
      {
        failed_only: z.boolean().optional().describe("Only requests that failed or got an HTTP error (400 and up)"),
        filter: z.string().optional().describe("Only requests whose address contains this")
      },
      async ({ failed_only, filter }) => {
        try {
          const entries = getBrowser().getNetwork().filter(entry => (!failed_only || entry.failure || entry.status >= 400) && (!filter || entry.url.includes(filter)));
          return text(entries.length ? entries.map(entry => `[${entry.time.slice(11, 23)}] ${entry.method} ${entry.url} ${entry.failure ? `failed: ${entry.failure}` : entry.status} (${entry.resourceType})`).join("\n") : "No requests.");
        } catch (e) {
          return failure(e);
        }
      },
      { annotations: { readOnlyHint: true } }),
    tool("browser_emulate",
      "Emulate a device in this conversation's browser: a page size (eg. 800x600, or a phone's 390x844), pixel ratio, mobile layout, touch, User-Agent and color scheme, as the developer tools' device mode does. It replaces the previous emulation, stays when the page navigates, and lasts until reset (or the browser closes). Meanwhile the page keeps this size whatever the size of the Browser tab, which shows it scaled to fit. A User-Agent or touch only counts for what the page loads or checks after it: reload when the page already decided.",
      {
        width: z.number().int().min(browserSizeRange.min).max(browserSizeRange.max).optional().describe("The page's width in CSS pixels. Default: the Browser tab's"),
        height: z.number().int().min(browserSizeRange.min).max(browserSizeRange.max).optional().describe("The page's height in CSS pixels. Default: the Browser tab's"),
        device_scale_factor: z.number().min(0.5).max(4).optional().describe("window.devicePixelRatio, eg. 3 for a recent iPhone. Default: the screen's"),
        mobile: z.boolean().optional().describe("Lay out as a phone or tablet: the page's meta viewport counts. Default false"),
        touch: z.boolean().optional().describe("A touch screen (navigator.maxTouchPoints, (pointer: coarse)). Default: as mobile"),
        user_agent: z.string().max(1000).optional().describe("The User-Agent to send and show in navigator.userAgent. Default: the browser's own"),
        color_scheme: z.enum(["light", "dark"]).optional().describe("prefers-color-scheme. Default: the system's"),
        reset: z.boolean().optional().describe("Stop emulating: back to the Browser tab's size and the browser's own settings (other fields are ignored)")
      },
      async ({ width, height, device_scale_factor, mobile, touch, user_agent, color_scheme, reset }) => {
        try {
          const browser = getBrowser();
          if (reset) {
            await browser.emulate(null);
            return text(`Stopped emulating.\n${await describe(browser)}`);
          }
          const emulation = {
            width: width ?? null,
            height: height ?? null,
            deviceScaleFactor: device_scale_factor ?? null,
            mobile: mobile === true,
            touch: touch ?? mobile === true,
            userAgent: user_agent?.trim() ?? "",
            colorScheme: color_scheme ?? ""
          } as const;
          const description = describeEmulation(emulation);
          if (!description)
            throw new Error("Say what to emulate (eg. width and height), or reset");
          await browser.emulate(emulation);
          const { width: pageWidth, height: pageHeight } = browser.getState();
          return text(`Emulating: ${description}. The page is ${pageWidth}×${pageHeight} CSS pixels.\n${await describe(browser)}`);
        } catch (e) {
          return failure(e);
        }
      },
      { annotations: { readOnlyHint: true } }),
    tool("browser_close",
      "Close this conversation's browser and its Browser tab. It keeps its cookies and logins for the next browser_open.",
      {},
      async () => {
        try {
          await browsers.close(convId);
          return text("The browser is closed.");
        } catch (e) {
          return failure(e);
        }
      })
  ];
}
