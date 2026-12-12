/* The conversations' browsers when the backend runs in the Electron app (see "In Electron" in doc/browser.md): each
   is a WebContentsView in the Electron window, which the backend drives with Playwright over CDP. The CDP messages
   go over the IPC channel to the Electron app (src/shared/electron.ts), where CdpBrowserProxy
   (electron/src/cdpproxy.ts) passes them on to the view's webContents.debugger. */

import { chromium, type Browser, type ConnectOverCDPTransport } from "playwright-core";
import { isElectronBackend, isElectronToBackend, type BackendToElectron, type CdpMessage, type ElectronToBackend } from "../shared/electron.ts";

/** Whether this backend gets its browsers from the Electron app: it says so, and it has the channel to it */
export function useElectronBrowsers() {
  return isElectronBackend() && Boolean(process.send);
}

type Listener = (msg: ElectronToBackend) => void;
const listeners = new Map<string, Set<Listener>>();
let listening = false;

function send(msg: BackendToElectron) {
  process.send?.(msg);
}

/** Listen to the Electron app's messages about conversation `convId`. Returns the function that stops listening */
function listen(convId: string, listener: Listener) {
  if (!listening) {
    listening = true;
    process.on("message", (msg: unknown) => {
      if (isElectronToBackend(msg))
        for (const each of listeners.get(msg.convId) ?? [])
          each(msg);
    });
  }
  let set = listeners.get(convId);
  if (!set)
    listeners.set(convId, set = new Set());
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size)
      listeners.delete(convId);
  };
}

/** Playwright's side of the CDP connection to a conversation's view */
class ElectronTransport implements ConnectOverCDPTransport {
  private readonly convId: string;
  private readonly stop: () => void;
  private closed = false;
  onmessage?: (message: object) => void;
  onclose?: (reason?: string) => void;

  constructor(convId: string) {
    this.convId = convId;
    this.stop = listen(convId, msg => {
      if (msg.type === "browser.cdp")
        this.onmessage?.(msg.message);
      else if (msg.type === "browser.closed")
        this.gone("The view closed");
    });
  }

  send(message: object) {
    if (!this.closed)
      send({ type: "browser.cdp", convId: this.convId, message: message as CdpMessage });
  }

  close() {
    this.gone();
  }

  private gone(reason?: string) {
    if (this.closed)
      return;
    this.closed = true;
    this.stop();
    this.onclose?.(reason);
  }
}

/** A conversation's view in the Electron window */
export interface ElectronView {
  browser: Browser;
  /** The size Browser tabs in browsers ask for, used while the view isn't shown in the Electron window */
  resize(width: number, height: number): void;
  close(): Promise<void>;
}

/** Ask the Electron app for conversation `convId`'s view, with its profile in `dir`, and connect Playwright to it */
export async function openElectronView(convId: string, dir: string): Promise<ElectronView> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error("The Electron app did not open the browser"));
    }, 30_000);
    const stop = listen(convId, msg => {
      if (msg.type !== "browser.opened")
        return;
      clearTimeout(timer);
      stop();
      if (msg.error)
        reject(new Error(`Cannot open the browser: ${msg.error}`));
      else
        resolve();
    });
    send({ type: "browser.open", convId, dir });
  });

  let browser: Browser;
  try {
    browser = await chromium.connectOverCDP(new ElectronTransport(convId), { timeout: 30_000 });
  } catch (e) {
    send({ type: "browser.close", convId });
    throw e;
  }
  return {
    browser,
    resize: (width, height) => send({ type: "browser.resize", convId, width, height }),
    async close() {
      send({ type: "browser.close", convId });
      await browser.close().catch(() => { });
    }
  };
}
