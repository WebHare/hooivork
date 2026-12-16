/* The UI inside a VS Code webview: what it asks of the extension besides the transport (see transport.ts), and
   what the extension put in the page */

import { vscode } from "./transport.ts"; //first: see there
import { useSyncExternalStore } from "react";
import { isFromExtension, type ExtensionMessage, type ExtensionStatus, type WebviewSetup } from "../../shared/webview.ts";
import type { ConversationLink } from "../../shared/links.ts";
import { setFileOpener } from "../editor.ts";
import { setConfirmer } from "../confirm.ts";
import { setChatLogSaver } from "../chatlog.ts";

const selectListeners = new Set<(convId: string) => void>();
const pendingConfirms = new Map<number, (ok: boolean) => void>();
/** The saveChatLog requests waiting for chatLogSaved, by id: called with its error, "" if none */
const pendingSaves = new Map<number, (error: string) => void>();
/** The ids of confirm and saveChatLog */
let nextConfirmId = 1;

window.addEventListener("message", (event: MessageEvent<ExtensionMessage>) => {
  if (!isFromExtension(event, window))
    return;
  const msg = event.data;
  if (msg.type === "select")
    for (const listener of selectListeners)
      listener(msg.convId);
  if (msg.type === "confirmed") {
    pendingConfirms.get(msg.id)?.(msg.ok);
    pendingConfirms.delete(msg.id);
  }
  if (msg.type === "extensionStatus") {
    extensionStatus = msg.status;
    extensionUpdate = { busy: false, error: "", done: false };
    notifyExtension();
  }
  if (msg.type === "extensionUpdated") {
    extensionUpdate = { busy: false, error: msg.error, done: !msg.error };
    notifyExtension();
  }
  if (msg.type === "chatLogSaved") {
    pendingSaves.get(msg.id)?.(msg.error);
    pendingSaves.delete(msg.id);
  }
});

//A webview can't download files: the extension fetches the log and asks where to save it
setChatLogSaver((workspaceId, convId) => new Promise((resolve, reject) => {
  const id = nextConfirmId++;
  pendingSaves.set(id, error => error ? reject(new Error(error)) : resolve());
  vscode.postMessage({ type: "saveChatLog", id, workspaceId, convId });
}));

//The webview's sandbox has no modals (confirm() returns false without asking): the extension asks instead
setConfirmer((message, action) => new Promise(resolve => {
  const id = nextConfirmId++;
  pendingConfirms.set(id, resolve);
  vscode.postMessage({ type: "confirm", id, message, action });
}));

//A click on a file reference opens it in VS Code, next to the view
setFileOpener((file, line) => vscode.postMessage({ type: "openFile", path: file, ...line ? { line } : {} }));

/** What the extension put in the page */
export const setup = JSON.parse(document.getElementById("root")!.dataset.hooivork ?? "{}") as WebviewSetup;

/** Open a workspace or conversation in the browser (see "Links to conversations" in doc/vscode-extension.md) */
export function openInBrowser(link: ConversationLink) {
  vscode.postMessage({ type: "openInBrowser", workspaceId: link.workspaceId, convId: link.convId });
}

/** Let the user choose another workspace (the extension reloads the webview with it) */
export function chooseWorkspace() {
  vscode.postMessage({ type: "chooseWorkspace" });
}

/** Listen to the extension asking to select a conversation. Returns the function to stop listening */
export function onSelectConversation(listener: (convId: string) => void) {
  selectListeners.add(listener);
  return () => void selectListeners.delete(listener);
}

/** How the extension compares with the backend: from the setup, then as the extension tells after reconnecting */
let extensionStatus: ExtensionStatus | null = setup.extensionStatus ?? null;
/** Where updating the extension is: busy, failed (error) or installed (done, the window must be reloaded) */
let extensionUpdate = { busy: false, error: "", done: false };
const extensionListeners = new Set<() => void>();
let extensionSnapshot = { status: extensionStatus, update: extensionUpdate };

function notifyExtension() {
  extensionSnapshot = { status: extensionStatus, update: extensionUpdate };
  for (const listener of extensionListeners)
    listener();
}

/** How the extension compares with the backend, and where updating it is */
export function useExtensionStatus() {
  return useSyncExternalStore(listener => {
    extensionListeners.add(listener);
    return () => void extensionListeners.delete(listener);
  }, () => extensionSnapshot);
}

/** Update the extension to the backend's build (answered with extensionUpdated) */
export function updateExtension() {
  extensionUpdate = { busy: true, error: "", done: false };
  notifyExtension();
  vscode.postMessage({ type: "updateExtension" });
}
