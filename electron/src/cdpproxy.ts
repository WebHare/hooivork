/* Makes one Electron WebContentsView look like a Chrome browser with one page, to Playwright's
   chromium.connectOverCDP(transport). Electron gives CDP access to a page (webContents.debugger), not to a browser:
   this answers the browser-level commands Playwright sends (Browser.*, Target.*) itself, and passes everything sent
   to the page's sessions on to the debugger. The same idea as VS Code's integrated browser
   (src/vs/platform/browserView/common/cdp/proxy.ts in microsoft/vscode).

   - The page is one target. Each session a client attaches to it (Target.setAutoAttach, Target.attachToTarget) gets
     its own id; commands on any of them go to the debugger, and the page's events go to all of them. As in Chrome,
     Target.attachedToTarget and detachedFromTarget go to the session that attached it: the root, or a session on the
     browser target (Target.attachToBrowserTarget, which Playwright's newCDPSession uses).
   - Targets the page itself has (iframes in another process, workers), which the debugger reports once a page
     session sends Target.setAutoAttach, keep the debugger's session ids, and are passed on as they are.
   - New pages, browser contexts and closing the browser are not supported: one page per conversation.

   It imports nothing of Electron, so it can be tested against a real Chrome page (test/electroncdp.test.ts). */

import type { CdpMessage } from "../../src/shared/electron.ts";

/** What the proxy uses of Electron's webContents.debugger, attached */
export interface PageDebugger {
  sendCommand(method: string, params?: object, sessionId?: string): Promise<unknown>;
  on(event: "message", listener: (event: unknown, method: string, params: unknown, sessionId?: string) => void): unknown;
  on(event: "detach", listener: (event: unknown, reason: string) => void): unknown;
}

/** The page behind the proxy */
export interface ProxyPage {
  readonly debugger: PageDebugger;
  getURL(): string;
  getTitle(): string;
  getUserAgent(): string;
  /** Close the page (Target.closeTarget) */
  close(): void;
}

/** Answered with an error, like Chrome does for a command it doesn't know */
class CdpError extends Error {
  readonly code: number;
  constructor(message: string, code = -32000) {
    super(message);
    this.code = code;
  }
}

/** The ids Playwright sees */
const pageTargetId = "hooivork-page";
const browserContextId = "hooivork-context";

export class CdpBrowserProxy {
  private readonly page: ProxyPage;
  private readonly emit: (message: CdpMessage) => void;
  /** The sessions clients attached to the page, with the session that attached each ("" for the root) */
  private readonly pageSessions = new Map<string, string>();
  /** Sessions on the browser target: they take browser-level commands, like the root */
  private readonly browserSessions = new Set<string>();
  private nextSession = 1;
  private autoAttached = false;
  private discovering = false;
  private detached = false;

  /** `emit` gets the answers and events for the client */
  constructor(page: ProxyPage, emit: (message: CdpMessage) => void) {
    this.page = page;
    this.emit = emit;
    page.debugger.on("message", (_event, method, params, sessionId) => {
      if (this.detached)
        return;
      if (sessionId) //a target of the page's own (an iframe, a worker): its session is the debugger's
        this.emit({ method, params: params as Record<string, unknown>, sessionId });
      else
        for (const session of this.pageSessions.keys())
          this.emit({ method, params: params as Record<string, unknown>, sessionId: session });
    });
    page.debugger.on("detach", () => this.pageGone());
  }

  /** The page closed or the debugger detached: the target is gone */
  pageGone() {
    if (this.detached)
      return;
    this.detached = true;
    for (const [sessionId, parent] of this.pageSessions)
      this.emit({ method: "Target.detachedFromTarget", params: { sessionId, targetId: pageTargetId }, ...(parent ? { sessionId: parent } : {}) });
    this.pageSessions.clear();
    if (this.discovering)
      this.emit({ method: "Target.targetDestroyed", params: { targetId: pageTargetId } });
  }

  /** Handle a message from the client */
  async handle(message: CdpMessage) {
    const { id, method, sessionId } = message;
    if (id === undefined || !method)
      return;
    const params = message.params ?? {};
    try {
      let result: unknown;
      if (sessionId && this.pageSessions.has(sessionId))
        result = await this.page.debugger.sendCommand(method, params);
      else if (!sessionId || this.browserSessions.has(sessionId))
        result = this.browserCommand(method, params, sessionId ?? "");
      else
        result = await this.page.debugger.sendCommand(method, params, sessionId);
      this.emit({ id, result: result ?? {}, ...(sessionId ? { sessionId } : {}) });
    } catch (e) {
      const error = e instanceof CdpError ? { code: e.code, message: e.message } : { code: -32000, message: (e as Error).message };
      this.emit({ id, error, ...(sessionId ? { sessionId } : {}) });
    }
  }

  private targetInfo() {
    return {
      targetId: pageTargetId,
      type: "page",
      title: this.page.getTitle(),
      url: this.page.getURL(),
      attached: this.pageSessions.size > 0,
      canAccessOpener: false,
      browserContextId
    };
  }

  /** A new session on the page, announced with Target.attachedToTarget to the session `parent` ("" for the root) */
  private attach(parent: string) {
    if (this.detached)
      throw new CdpError(`No target with given id found`);
    const sessionId = `hooivork-session-${this.nextSession++}`;
    this.pageSessions.set(sessionId, parent);
    //waitingForDebugger: the page runs already
    this.emit({ method: "Target.attachedToTarget", params: { sessionId, targetInfo: this.targetInfo(), waitingForDebugger: false }, ...(parent ? { sessionId: parent } : {}) });
    return sessionId;
  }

  /** A browser-level command, on the root or a session on the browser target (`session`, "" for the root) */
  private browserCommand(method: string, params: Record<string, unknown>, session: string): unknown {
    const toSession = session ? { sessionId: session } : {};
    switch (method) {
      case "Browser.getVersion": {
        const userAgent = this.page.getUserAgent();
        const chrome = /Chrome\/([\d.]+)/.exec(userAgent)?.[1] ?? "0.0.0.0";
        return { protocolVersion: "1.3", product: `Chrome/${chrome}`, revision: "", userAgent, jsVersion: "" };
      }
      case "Browser.getWindowForTarget":
        return { windowId: 1, bounds: { left: 0, top: 0, width: 0, height: 0, windowState: "normal" } };
      //The view is the window: settings for the browser as a whole don't apply
      case "Browser.setDownloadBehavior":
      case "Browser.setWindowBounds":
      case "Browser.grantPermissions":
      case "Browser.resetPermissions":
      case "Browser.close": //the backend closes the view itself
        return {};
      case "Target.setDiscoverTargets":
        if (params.discover && !this.discovering && !this.detached)
          this.emit({ method: "Target.targetCreated", params: { targetInfo: this.targetInfo() }, ...toSession });
        this.discovering = Boolean(params.discover);
        return {};
      case "Target.setAutoAttach":
        //Attach as Chrome does: before it answers, so the page is known once it has
        if (params.autoAttach && !this.autoAttached && !this.detached) {
          this.autoAttached = true;
          this.attach(session);
        }
        return {};
      case "Target.getTargets":
        return { targetInfos: this.detached ? [] : [this.targetInfo()] };
      case "Target.getTargetInfo":
        if (params.targetId === pageTargetId)
          return { targetInfo: this.targetInfo() };
        if (params.targetId)
          throw new CdpError("No target with given id found");
        return { targetInfo: { targetId: "hooivork-browser", type: "browser", title: "", url: "", attached: true, canAccessOpener: false } };
      case "Target.getBrowserContexts":
        return { browserContextIds: [] };
      case "Target.attachToTarget":
        if (params.targetId !== pageTargetId)
          throw new CdpError("No target with given id found");
        return { sessionId: this.attach(session) };
      case "Target.attachToBrowserTarget": {
        const sessionId = `hooivork-browser-session-${this.nextSession++}`;
        this.browserSessions.add(sessionId);
        this.emit({ method: "Target.attachedToTarget", params: { sessionId, targetInfo: { targetId: "hooivork-browser", type: "browser", title: "", url: "", attached: true, canAccessOpener: false }, waitingForDebugger: false }, ...toSession });
        return { sessionId };
      }
      case "Target.detachFromTarget": {
        const sessionId = String(params.sessionId ?? "");
        if (this.browserSessions.delete(sessionId))
          return {};
        const parent = this.pageSessions.get(sessionId);
        if (parent === undefined)
          throw new CdpError("No session with given id");
        this.pageSessions.delete(sessionId);
        this.emit({ method: "Target.detachedFromTarget", params: { sessionId, targetId: pageTargetId }, ...(parent ? { sessionId: parent } : {}) });
        return {};
      }
      case "Target.activateTarget":
        return {};
      case "Target.closeTarget":
        if (params.targetId !== pageTargetId)
          throw new CdpError("No target with given id found");
        this.page.close();
        return { success: true };
      case "Target.createTarget":
      case "Target.createBrowserContext":
        throw new CdpError("Not supported: a conversation's browser has one page");
      default:
        throw new CdpError(`'${method}' wasn't found`, -32601);
    }
  }
}
