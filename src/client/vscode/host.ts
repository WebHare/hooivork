/* The UI inside a VS Code webview: talks to the backend through the extension (see shared/webview.ts). Imported
   first by main.tsx, so the transport is installed before anything calls the API or opens the socket */

import type { ExtensionMessage, WebviewMessage, WebviewSetup } from "../../shared/webview.ts";
import type { ConversationLink } from "../../shared/links.ts";
import { setFileOpener } from "../editor.ts";
import { setTransport, type TransportResponse, type TransportSocketHandlers } from "../transport.ts";

interface VsCodeApi {
  postMessage(message: WebviewMessage): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();

const pendingCalls = new Map<number, (response: TransportResponse) => void>();
const sockets = new Map<number, TransportSocketHandlers>();
const selectListeners = new Set<(convId: string) => void>();
let nextId = 1;

/** How long a call waits for its result. The extension gives up on the backend after 2 minutes (callTimeoutMs in
    vscode-extension/src/backend.ts) and answers with an error, but its result can still get lost, eg. when the view
    was being moved. Without an end the caller would wait forever: a chat would stop showing new messages */
const callTimeoutMs = 2.5 * 60_000;

window.addEventListener("message", (event: MessageEvent<ExtensionMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case "result": {
      const resolve = pendingCalls.get(msg.id);
      pendingCalls.delete(msg.id);
      resolve?.({ status: msg.status, body: msg.body });
      break;
    }
    case "socket.open":
      sockets.get(msg.socketId)?.onOpen();
      break;
    case "socket.message":
      sockets.get(msg.socketId)?.onMessage(msg.data);
      break;
    case "socket.closed": {
      const handlers = sockets.get(msg.socketId);
      sockets.delete(msg.socketId);
      handlers?.onClose();
      break;
    }
    case "select":
      for (const listener of selectListeners)
        listener(msg.convId);
      break;
  }
});

setTransport({
  call(method, body) {
    const id = nextId++;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        pendingCalls.delete(id);
        resolve({ status: 0, body: { error: `No answer to ${method} from the Hooivork extension` } });
      }, callTimeoutMs);
      pendingCalls.set(id, response => {
        clearTimeout(timer);
        resolve(response);
      });
      vscode.postMessage({ type: "call", id, method, body });
    });
  },
  callWhileLeaving(method, body) {
    vscode.postMessage({ type: "callWhileLeaving", method, body });
  },
  connect(handlers) {
    const socketId = nextId++;
    sockets.set(socketId, handlers);
    vscode.postMessage({ type: "socket.connect", socketId });
    return {
      send: data => vscode.postMessage({ type: "socket.send", socketId, data }),
      close: () => {
        if (sockets.delete(socketId)) {
          vscode.postMessage({ type: "socket.close", socketId });
          handlers.onClose();
        }
      }
    };
  }
});

//A click on a file reference opens it in VS Code, next to the view
setFileOpener((file, line) => vscode.postMessage({ type: "openFile", path: file, ...line ? { line } : {} }));

/** What the extension put in the page */
export const setup = JSON.parse(document.getElementById("root")!.dataset.hooivork ?? "{}") as WebviewSetup;

/** Open a workspace or conversation in the browser (see "Links to conversations" in doc/vscode-extension.md) */
export function openInBrowser(link: ConversationLink) {
  vscode.postMessage({ type: "openInBrowser", taskId: link.taskId, convId: link.convId });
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
