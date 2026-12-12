/* Claude's tools for the conversation's browser (browser.ts, see doc/browser.md). They all work on the one page of
   this conversation, which the user sees in the conversation's Browser tab. browser_open opens that tab; the other
   tools need it open. Only browser_open is always loaded: the others are deferred behind ToolSearch until Claude
   needs them, so conversations that never use a browser don't carry their descriptions.

   Looking (snapshot, screenshot, console, network) and opening, navigating and closing are allowed without asking
   (see allowedBrowserToolNames). Acting on the page (click, type, press, evaluate) goes through the permission mode
   like any other tool: it can submit forms, buy things or change data as the user, since it runs with their
   logins in that browser. */

import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { browsers, type ConversationBrowser } from "./browser.ts";

/** How much text a tool returns at most, so a big page doesn't fill Claude's context */
const maxText = 40_000;

/** The browser tools that never need permission (see the top of this file) */
export const allowedBrowserToolNames = ["browser_open", "browser_navigate", "browser_snapshot", "browser_screenshot", "browser_console", "browser_network", "browser_close"];

export const browserInstructions = `This conversation has a browser of its own: a real Chrome page that the user sees in the conversation's Browser tab, and can use there too. When the user asks you to open, look at, test or debug a web page or app (eg. the site you are working on, on localhost), call browser_open with its address: that opens the Browser tab for the user. Then use the other browser_ tools on that same page: browser_snapshot to read it (the accessibility tree, which is cheaper than a screenshot), browser_screenshot to see it, browser_click, browser_type and browser_press to use it, browser_console and browser_network for the developer tools' console and network requests, and browser_evaluate to run JavaScript in it. The browser keeps its cookies and logins between uses. Don't use it unless the user asked for a browser or a page, and prefer show_page only for a page the user should work in without you.`;

function text(value: string) {
  const trimmed = value.length > maxText ? `${value.slice(0, maxText)}\n… (cut off: ${value.length - maxText} more characters)` : value;
  return { content: [{ type: "text" as const, text: trimmed }] };
}

function failure(e: unknown) {
  return { content: [{ type: "text" as const, text: (e as Error).message }], isError: true };
}

/** The selector or point a click or typing aims at */
const target = {
  selector: z.string().optional().describe("A Playwright selector: CSS (eg. '#save'), text ('text=Save'), or role ('role=button[name=\"Save\"]'), as in browser_snapshot. Must match one element"),
  x: z.number().optional().describe("Or the x coordinate in the page (CSS pixels, as in browser_screenshot)"),
  y: z.number().optional().describe("And the y coordinate")
};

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

  async function describe(browser: ConversationBrowser) {
    return `The page is at ${browser.page.url()}, titled "${await browser.page.title().catch(() => "")}".`;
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
          return text(`The browser is open in the Browser tab. ${await describe(browser)}`);
        } catch (e) {
          return failure(e);
        }
      },
      { alwaysLoad: true }),
    tool("browser_navigate",
      "Go to an address in this conversation's browser, or back, forward or reload.",
      {
        url: z.string().optional().describe("The address to go to"),
        action: z.enum(["back", "forward", "reload"]).optional().describe("Instead of an address")
      },
      async ({ url, action }) => {
        try {
          const browser = getBrowser();
          if (action === "back")
            await browser.goBack();
          else if (action === "forward")
            await browser.goForward();
          else if (action === "reload")
            await browser.reload();
          else if (url?.trim()) {
            const response = await browser.navigate(url);
            if (response && !response.ok())
              return text(`HTTP ${response.status()}. ${await describe(browser)}`);
          } else
            throw new Error("Give an address or an action");
          return text(await describe(browser));
        } catch (e) {
          return failure(e);
        }
      },
      {}),
    tool("browser_snapshot",
      "Read the page in this conversation's browser as its accessibility tree (YAML: roles, names, text, links). Cheaper than a screenshot. Roles and names in it make selectors for browser_click and browser_type, eg. role=button[name=\"Save\"].",
      {
        selector: z.string().optional().describe("Only this part of the page (a Playwright selector). Default the whole page")
      },
      async ({ selector }) => {
        try {
          const browser = getBrowser();
          const snapshot = await browser.page.locator(selector || "body").first().ariaSnapshot({ timeout: 10_000 });
          return text(`${await describe(browser)}\n\n${snapshot}`);
        } catch (e) {
          return failure(e);
        }
      },
      { annotations: { readOnlyHint: true } }),
    tool("browser_screenshot",
      "See the page in this conversation's browser: a screenshot of what is in view (or of the full page).",
      {
        full_page: z.boolean().optional().describe("The whole page instead of what is in view")
      },
      async ({ full_page }) => {
        try {
          const browser = getBrowser();
          const data = await browser.page.screenshot({ type: "png", fullPage: full_page === true, timeout: 15_000 });
          return { content: [{ type: "image" as const, data: data.toString("base64"), mimeType: "image/png" }, { type: "text" as const, text: await describe(browser) }] };
        } catch (e) {
          return failure(e);
        }
      },
      { annotations: { readOnlyHint: true } }),
    tool("browser_click",
      "Click an element in this conversation's browser, by selector or at a point.",
      {
        ...target,
        double: z.boolean().optional().describe("Double-click"),
        button: z.enum(["left", "right", "middle"]).optional()
      },
      async ({ selector, x, y, double, button }) => {
        try {
          const browser = getBrowser();
          const options = { button: button ?? "left", clickCount: double ? 2 : 1 } as const;
          if (selector)
            await browser.page.locator(selector).click({ ...options, timeout: 10_000 });
          else if (x !== undefined && y !== undefined)
            await browser.page.mouse.click(x, y, options);
          else
            throw new Error("Give a selector, or x and y");
          await browser.page.waitForLoadState("load", { timeout: 10_000 }).catch(() => { });
          return text(`Clicked. ${await describe(browser)}`);
        } catch (e) {
          return failure(e);
        }
      },
      {}),
    tool("browser_type",
      "Type text into a field in this conversation's browser: replaces the field's value. Without a selector it types at the focus.",
      {
        selector: target.selector,
        text: z.string().describe("The text"),
        submit: z.boolean().optional().describe("Press Enter afterwards")
      },
      async ({ selector, text: value, submit }) => {
        try {
          const browser = getBrowser();
          if (selector)
            await browser.page.locator(selector).fill(value, { timeout: 10_000 });
          else
            await browser.page.keyboard.insertText(value);
          if (submit) {
            await browser.page.keyboard.press("Enter");
            await browser.page.waitForLoadState("load", { timeout: 10_000 }).catch(() => { });
          }
          return text(`Typed. ${await describe(browser)}`);
        } catch (e) {
          return failure(e);
        }
      },
      {}),
    tool("browser_press",
      "Press a key or key combination in this conversation's browser, eg. Enter, Escape, ArrowDown, Control+a.",
      {
        key: z.string().describe("The key, as Playwright names it (eg. Enter, Tab, Shift+Tab, Meta+k)")
      },
      async ({ key }) => {
        try {
          const browser = getBrowser();
          await browser.page.keyboard.press(key);
          return text(`Pressed ${key}. ${await describe(browser)}`);
        } catch (e) {
          return failure(e);
        }
      },
      {}),
    tool("browser_evaluate",
      "Run JavaScript in the page of this conversation's browser, as in the developer tools' console, and get its result as JSON. An expression, or a function body with return. Awaits a promise.",
      {
        expression: z.string().describe("eg. document.title, or [...document.querySelectorAll('a')].map(a => a.href)")
      },
      async ({ expression }) => {
        try {
          const browser = getBrowser();
          const result = await browser.cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true, replMode: true, timeout: 30_000 }) as { result: { value?: unknown; description?: string; type: string }; exceptionDetails?: { exception?: { description?: string }; text: string } };
          if (result.exceptionDetails)
            throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
          const value = result.result.value !== undefined ? JSON.stringify(result.result.value, null, 2) : result.result.description ?? result.result.type;
          return text(value ?? "undefined");
        } catch (e) {
          return failure(e);
        }
      },
      {}),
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
      },
      {})
  ];
}
