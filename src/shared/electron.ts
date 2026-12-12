/* The channel between the Electron app (electron/src/main.ts) and the backend it starts, when Hooivork runs in
   Electron (see "In Electron" in doc/browser.md). It is the launcher's IPC channel (launcher.ts): the Electron app
   takes the launcher's place, so it also gets { type: "restart" }.

   The conversations' browsers are then WebContentsViews in the Electron window, and the backend drives them with
   Playwright over CDP through this channel: Electron's CdpBrowserProxy (electron/src/cdpproxy.ts) makes each view
   look like a browser with one page. */

/** What the backend sends the Electron app */
export type BackendToElectron =
  /** Create the conversation's view, with its profile in `dir`. Electron answers with browser.opened */
  | { type: "browser.open"; convId: string; dir: string }
  /** A CDP message from Playwright for the conversation's view */
  | { type: "browser.cdp"; convId: string; message: CdpMessage }
  /** The size the Browser tabs in browsers ask for. Only applies while the view isn't shown in the Electron window */
  | { type: "browser.resize"; convId: string; width: number; height: number }
  /** Close the conversation's view */
  | { type: "browser.close"; convId: string };

/** What the Electron app sends the backend */
export type ElectronToBackend =
  | { type: "browser.opened"; convId: string; error?: string }
  /** A CDP message for Playwright from the conversation's view */
  | { type: "browser.cdp"; convId: string; message: CdpMessage }
  /** The view is gone (eg. its renderer crashed) */
  | { type: "browser.closed"; convId: string }
  /** The view is shown in the Electron window, or not any more: while shown, someone looks at it (it doesn't close by
      itself then) */
  | { type: "browser.shown"; convId: string; shown: boolean };

/** A CDP message: a command (id, method), its answer (id, result or error) or an event (method, no id) */
export interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: unknown;
  error?: { code: number; message: string };
}

/** Whether the backend runs in Electron and gets its browsers from it */
export function isElectronBackend(env: NodeJS.ProcessEnv = process.env) {
  return env.HOOIVORK_ELECTRON === "1";
}

export function isElectronToBackend(msg: unknown): msg is ElectronToBackend {
  if (typeof msg !== "object" || msg === null)
    return false;
  const { type, convId } = msg as { type?: unknown; convId?: unknown };
  return typeof convId === "string" && (type === "browser.opened" || type === "browser.cdp" || type === "browser.closed" || type === "browser.shown");
}

export function isBackendToElectron(msg: unknown): msg is BackendToElectron {
  if (typeof msg !== "object" || msg === null)
    return false;
  const { type, convId } = msg as { type?: unknown; convId?: unknown };
  return typeof convId === "string" && (type === "browser.open" || type === "browser.cdp" || type === "browser.resize" || type === "browser.close");
}

/** Where the Browser tab's page goes in the Electron window, in CSS pixels of the Hooivork page */
export interface BrowserRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the Electron app's preload (electron/src/preload.ts) gives the Hooivork page, as window.hooivorkElectron */
export interface HooivorkElectron {
  /** Show conversation `convId`'s browser natively at `rect`, or hide it (null). Only one shows at a time */
  showBrowser(convId: string, rect: BrowserRect | null): void;
  /** Show `count` (the conversations waiting for the user) on the app's dock icon, nothing for 0 */
  setBadgeCount(count: number): void;
}

export function isBrowserRect(rect: unknown): rect is BrowserRect {
  if (typeof rect !== "object" || rect === null)
    return false;
  const { x, y, width, height } = rect as Record<string, unknown>;
  return [x, y, width, height].every(n => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 100_000) && (width as number) >= 0 && (height as number) >= 0;
}
