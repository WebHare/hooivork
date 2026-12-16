/* The Hooivork extension for VS Code: shows the Hooivork workspace that belongs to this window (its conversations,
   todo list and chat) in a view, talking to the same backend as the browser. The UI is Hooivork's own
   (src/client/vscode/, built into media/); this relays its API calls and WebSocket to the backend, and shows its
   notifications. See doc/vscode-extension.md */

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { ExtensionBuild, ExtensionMessage, ExtensionStatus, WebviewMessage, WebviewSetup } from "../../src/shared/webview.ts";
import type { ServerMessage } from "../../src/shared/protocol.ts";
import { browserUrl, callBackend, checkExtension, connectBackend, fetchChatLog, findBackend, getHomeDir, readOwnBuild, type BackendAddress } from "./backend.ts";
import { matchWorkspaces, workspaceIdFromWorkspaceFile, type WorkspaceFolders } from "./workspace.ts";

const viewType = "hooivork.workspace";
/** The workspace chosen for this window, in its workspaceState */
const chosenKey = "hooivork.workspaceId";
/** Where versions from before the code called workspaces workspaces (instead of tasks) kept it */
const oldChosenKey = "hooivork.taskId";

export function activate(context: vscode.ExtensionContext) {
  const provider = new WorkspaceViewProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(viewType, provider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand("hooivork.chooseWorkspace", () => provider.chooseWorkspace()),
    vscode.commands.registerCommand("hooivork.reload", () => provider.reload()),
    vscode.commands.registerCommand("hooivork.showNotified", () => provider.showNotified()),
    provider,
    vscode.workspace.onDidChangeConfiguration(e => e.affectsConfiguration("hooivork.home") && provider.reload())
  );
}

export function deactivate() { }

function homeDir() {
  return getHomeDir(vscode.workspace.getConfiguration("hooivork").get<string>("home"));
}

async function listWorkspaceFolders(backend: BackendAddress): Promise<WorkspaceFolders[]> {
  const workspaces = await call<{ id: string; title: string }[]>(backend, "listWorkspaces", null);
  return await Promise.all(workspaces.map(async t => {
    const details = await call<{ folders: { path: string }[] }>(backend, "getWorkspace", { workspaceId: t.id }).catch(() => ({ folders: [] }));
    return { id: t.id, title: t.title, folders: details.folders.map(f => f.path) };
  }));
}

async function call<T>(backend: BackendAddress, method: string, params: unknown, timeoutMs?: number): Promise<T> {
  const response = await callBackend(backend, method, JSON.stringify(params), timeoutMs);
  const body = (response.body ?? {}) as { result?: unknown; error?: string };
  if (response.status !== 200)
    throw new Error(body.error ?? `Hooivork's ${method} failed (${response.status})`);
  return body.result as T;
}

/** How long the status bar shows a notification */
const statusBarTimeout = 15_000;

class WorkspaceViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private context: vscode.ExtensionContext;
  private view: vscode.WebviewView | undefined;
  private backend: BackendAddress | undefined;
  private workspaceId = "";
  private sockets = new Map<number, ReturnType<typeof connectBackend>>();
  /** The latest notification, in the status bar until statusBarTimeout */
  private statusItem: vscode.StatusBarItem | undefined;
  private statusTimer: ReturnType<typeof setTimeout> | undefined;
  private lastNotified = "";
  /** The conversations that wanted you since you last looked at the view: the count in the view's badge */
  private notified = new Set<string>();
  private windowState: vscode.Disposable;
  /** This extension's build, compared with the backend's */
  private ownBuild: ExtensionBuild;
  /** How it compares, as the view last heard. null: up to date */
  private extensionStatus: ExtensionStatus | null = null;
  private updating = false;

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
    this.ownBuild = readOwnBuild(context.extensionPath, String((context.extension.packageJSON as { version?: unknown }).version ?? ""));
    this.windowState = vscode.window.onDidChangeWindowState(() => this.clearIfLooking());
  }

  dispose() {
    clearTimeout(this.statusTimer);
    this.statusItem?.dispose();
    this.windowState.dispose();
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "media")] };
    view.webview.onDidReceiveMessage((msg: WebviewMessage) => this.onMessage(msg));
    view.onDidChangeVisibility(() => this.clearIfLooking());
    view.onDidDispose(() => {
      this.closeSockets();
      this.view = undefined;
    });
    //Right away, while reload() looks for the backend: a page with its security policy, never an empty one
    view.webview.html = this.getHtml(view.webview, null);
    void this.reload();
  }

  /** Find the backend and the workspace again, and load the UI anew */
  async reload() {
    if (!this.view)
      return;
    this.closeSockets();
    const setup: WebviewSetup = { workspaceId: "", problem: "" };
    try {
      this.backend = await findBackend(homeDir());
      setup.origin = this.backend.origin;
      this.extensionStatus = await checkExtension(this.backend, this.ownBuild);
      if (this.extensionStatus)
        setup.extensionStatus = this.extensionStatus;
      this.workspaceId = setup.workspaceId = await this.findWorkspace(this.backend);
      if (!setup.workspaceId)
        setup.problem = "This window isn't one of your Hooivork workspaces. Open it with Open in VS Code in Hooivork, or choose the workspace to show here.";
    } catch (e) {
      this.backend = undefined;
      this.workspaceId = "";
      setup.problem = (e as Error).message;
    }
    this.view.webview.html = this.getHtml(this.view.webview, setup);
  }

  /** The workspace for this window: the one chosen for it, the one whose .code-workspace file is open, or the one
      with the window's folders. "" if none fits or several do */
  private async findWorkspace(backend: BackendAddress): Promise<string> {
    const workspaces = await listWorkspaceFolders(backend);
    const exists = (id: string | null | undefined) => Boolean(id && workspaces.some(t => t.id === id));

    const chosen = this.context.workspaceState.get<string>(chosenKey) ?? this.context.workspaceState.get<string>(oldChosenKey);
    if (exists(chosen))
      return chosen!;
    const file = vscode.workspace.workspaceFile;
    const fromFile = file?.scheme === "file" ? workspaceIdFromWorkspaceFile(file.fsPath, homeDir()) : null;
    if (exists(fromFile))
      return fromFile!;
    const windowFolders = (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === "file").map(f => f.uri.fsPath);
    const matches = matchWorkspaces(workspaces, windowFolders);
    return matches.length === 1 ? matches[0].id : "";
  }

  async chooseWorkspace() {
    try {
      const backend = this.backend ?? await findBackend(homeDir());
      const workspaces = await listWorkspaceFolders(backend);
      if (!workspaces.length) {
        void vscode.window.showInformationMessage("Hooivork has no workspaces yet.");
        return;
      }
      const windowFolders = (vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath);
      const matching = new Set(matchWorkspaces(workspaces, windowFolders).map(t => t.id));
      const picked = await vscode.window.showQuickPick(
        [...workspaces].sort((a, b) => Number(matching.has(b.id)) - Number(matching.has(a.id)))
          .map(t => ({ label: t.title, description: t.folders.filter(Boolean).join(", "), detail: matching.has(t.id) ? "Has this window's folders" : undefined, id: t.id, picked: t.id === this.workspaceId })),
        { title: "Hooivork workspace for this window", placeHolder: "The workspace to show in this window" });
      if (!picked)
        return;
      await this.context.workspaceState.update(chosenKey, picked.id);
      await this.reload();
      this.view?.show(true);
    } catch (e) {
      void vscode.window.showErrorMessage((e as Error).message);
    }
  }

  private post(msg: ExtensionMessage) {
    void this.view?.webview.postMessage(msg);
  }

  private async onMessage(msg: WebviewMessage) {
    switch (msg.type) {
      case "call": {
        const response = this.backend
          ? await callBackend(this.backend, msg.method, msg.body)
          : { status: 0, body: { error: "Hooivork isn't reachable" } };
        this.post({ type: "result", id: msg.id, ...response });
        break;
      }
      case "callWhileLeaving":
        if (this.backend)
          void callBackend(this.backend, msg.method, msg.body);
        break;
      case "socket.connect": {
        if (!this.backend) {
          this.post({ type: "socket.closed", socketId: msg.socketId });
          break;
        }
        const socketId = msg.socketId;
        this.sockets.set(socketId, connectBackend(this.backend, {
          onOpen: () => {
            this.post({ type: "socket.open", socketId });
            //(Re)connected, eg. after the backend restarted: it may be another build now
            void this.recheckExtension();
          },
          onMessage: data => {
            this.notify(data);
            this.post({ type: "socket.message", socketId, data });
          },
          onClose: () => {
            this.sockets.delete(socketId);
            this.post({ type: "socket.closed", socketId });
          }
        }));
        break;
      }
      case "socket.send":
        this.sockets.get(msg.socketId)?.send(msg.data);
        break;
      case "socket.close":
        this.sockets.get(msg.socketId)?.close();
        this.sockets.delete(msg.socketId);
        break;
      case "chooseWorkspace":
        void this.chooseWorkspace();
        break;
      case "openFile":
        void openFile(msg.path, msg.line);
        break;
      case "confirm": {
        const [question, ...details] = String(msg.message).split("\n");
        const action = String(msg.action) || "OK";
        const choice = await vscode.window.showWarningMessage(question, { modal: true, detail: details.join("\n").trim() || undefined }, action);
        this.post({ type: "confirmed", id: msg.id, ok: choice === action });
        break;
      }
      case "saveChatLog": {
        const error = await this.saveChatLog(msg.workspaceId, msg.convId).then(() => "", (e: Error) => e.message);
        this.post({ type: "chatLogSaved", id: msg.id, error });
        break;
      }
      case "updateExtension":
        void this.updateExtension();
        break;
      case "openInBrowser": {
        const url = this.backend && typeof msg.workspaceId === "string" && typeof msg.convId === "string" ? browserUrl(this.backend, msg) : null;
        if (url)
          void vscode.env.openExternal(vscode.Uri.parse(url, true));
        break;
      }
    }
  }

  /** Compare the extension with the backend again, and tell the view when that changed */
  private async recheckExtension() {
    if (!this.backend)
      return;
    const status = await checkExtension(this.backend, this.ownBuild);
    if (JSON.stringify(status) === JSON.stringify(this.extensionStatus))
      return;
    this.extensionStatus = status;
    this.post({ type: "extensionStatus", status });
  }

  /** Update the extension: the backend gives the .vsix of its build (building it first in a checkout), which VS Code
      installs. The new code only runs after the window is reloaded */
  private async updateExtension() {
    if (this.updating)
      return;
    this.updating = true;
    try {
      const backend = this.backend;
      if (!backend)
        throw new Error("Hooivork isn't reachable");
      const prepared = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Updating the Hooivork extension…" },
        async () => {
          const result = await call<{ vsixPath?: unknown; version?: unknown }>(backend, "prepareExtension", null, 6 * 60_000);
          //Only a packaged extension, by its absolute path
          if (typeof result.vsixPath !== "string" || !path.isAbsolute(result.vsixPath) || !result.vsixPath.endsWith(".vsix"))
            throw new Error("Hooivork didn't give a packaged extension");
          await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(result.vsixPath));
          return result;
        });
      this.post({ type: "extensionUpdated", error: "" });
      const choice = await vscode.window.showInformationMessage(`The Hooivork extension was updated to ${String(prepared.version)}. Reload the window to use it.`, "Reload Window");
      if (choice)
        await vscode.commands.executeCommand("workbench.action.reloadWindow");
    } catch (e) {
      this.post({ type: "extensionUpdated", error: `Cannot update the Hooivork extension: ${(e as Error).message}` });
    } finally {
      this.updating = false;
    }
  }

  /** Download log in the view: fetch the conversation's log from the backend (only by its ids) and save it where
      the user chooses. Resolves without saving when the user cancels */
  private async saveChatLog(workspaceId: unknown, convId: unknown) {
    if (!this.backend)
      throw new Error("Hooivork isn't reachable");
    if (typeof workspaceId !== "string" || typeof convId !== "string")
      throw new Error("Invalid workspace or conversation id");
    const log = await fetchChatLog(this.backend, workspaceId, convId);
    const downloads = path.join(os.homedir(), "Downloads");
    const target = await vscode.window.showSaveDialog({
      title: "Save the conversation's log",
      defaultUri: vscode.Uri.file(path.join(existsSync(downloads) ? downloads : os.homedir(), log.fileName)),
      filters: { HTML: ["html"] }
    });
    if (target)
      await vscode.workspace.fs.writeFile(target, log.html);
  }

  /** Whether you're looking at the view: it is visible and the window has the focus */
  private isLooking() {
    return Boolean(this.view?.visible && vscode.window.state.focused);
  }

  /** A conversation of this window's workspace wants you: unless you're looking at the view, count it in the view's
      badge and show it in the status bar (replacing the one before) or as a popup, per hooivork.notificationStyle */
  private notify(data: string) {
    if (!data.includes('"notify"'))
      return;
    const msg = JSON.parse(data) as ServerMessage;
    const config = vscode.workspace.getConfiguration("hooivork");
    if (msg.type !== "notify" || msg.workspaceId !== this.workspaceId || !config.get<boolean>("notifications", true))
      return;
    if (this.isLooking())
      return;
    this.notified.add(msg.convId);
    this.updateBadge();
    if (config.get<string>("notificationStyle", "statusBar") === "popup") {
      void vscode.window.showInformationMessage(msg.body, "Show").then(choice => {
        if (choice === "Show")
          this.showConversation(msg.convId);
      });
      return;
    }
    this.lastNotified = msg.convId;
    this.statusItem ??= vscode.window.createStatusBarItem("hooivork.notification", vscode.StatusBarAlignment.Right, 1000);
    this.statusItem.name = "Hooivork notification";
    this.statusItem.text = `$(bell-dot) ${msg.body.length > 60 ? msg.body.slice(0, 59) + "…" : msg.body}`;
    this.statusItem.tooltip = `${msg.body}\n\nClick to show it in Hooivork`;
    this.statusItem.command = "hooivork.showNotified";
    this.statusItem.show();
    clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => this.statusItem?.hide(), statusBarTimeout);
  }

  /** The status bar's notification was clicked */
  showNotified() {
    this.statusItem?.hide();
    if (this.lastNotified)
      this.showConversation(this.lastNotified);
  }

  private showConversation(convId: string) {
    this.view?.show(false);
    this.post({ type: "select", convId });
  }

  private updateBadge() {
    if (!this.view)
      return;
    const count = this.notified.size;
    this.view.badge = count ? { value: count, tooltip: count === 1 ? "A conversation wants you" : `${count} conversations want you` } : undefined;
  }

  /** You're looking at the view (again): you've seen what wanted you */
  private clearIfLooking() {
    if (!this.isLooking())
      return;
    this.notified.clear();
    this.updateBadge();
    clearTimeout(this.statusTimer);
    this.statusItem?.hide();
  }

  private closeSockets() {
    for (const socket of this.sockets.values())
      socket.close();
    this.sockets.clear();
  }

  /** The webview's page: the UI with `setup`, or with null a page that says it is loading */
  private getHtml(webview: vscode.Webview, setup: WebviewSetup | null) {
    const media = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "media", name));
    const nonce = randomBytes(18).toString("base64url");
    const attr = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    //Images in the chat and the message box are data: and blob: URLs. React and the panels set inline styles
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `img-src ${webview.cspSource} data: blob:`,
      //Pages Claude embeds in the chat with show_page: https:, and http: only on this machine (see shared/pages.ts; CSP
      //can't name an IPv6 address, so not [::1])
      "frame-src https: http://127.0.0.1:* http://localhost:* http://*.localhost:*",
      `font-src ${webview.cspSource}`
    ].join("; ");
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${media("webview.css")}">
</head>
<body>
${setup
    ? `<div id="root" data-hooivork="${attr(JSON.stringify(setup))}"></div>
<script type="module" nonce="${nonce}" src="${media("webview.js")}"></script>`
    : `<p class="vscode-loading">Looking for Hooivork…</p>`}
</body>
</html>`;
  }
}

/** Open a file from the webview (a file reference in the chat) at a line. Only a plain absolute path: never a URI,
    which could be a command: or another scheme that does more than show a file */
async function openFile(file: unknown, line: unknown) {
  if (typeof file !== "string" || !path.isAbsolute(file) || file.includes("\0"))
    return;
  const lineNo = typeof line === "number" && Number.isInteger(line) && line > 0 ? line : 0;
  try {
    const position = new vscode.Position(Math.max(0, lineNo - 1), 0);
    await vscode.window.showTextDocument(vscode.Uri.file(file), {
      preview: true,
      ...lineNo ? { selection: new vscode.Range(position, position) } : {}
    });
  } catch (e) {
    void vscode.window.showErrorMessage(`Can't open ${file}: ${(e as Error).message}`);
  }
}
