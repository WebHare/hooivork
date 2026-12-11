/* The transport of the UI in a VS Code webview: API calls and the WebSocket go to the extension (see
   shared/webview.ts), which relays them to the backend. Imported first by main.tsx (and host.ts).

   It must not import anything that talks to the backend (only ../transport.ts, ../../shared/webview.ts and types):
   ES modules run their imports first, so such a module would open the socket with the browser's transport before
   this one is installed, and the view would stay "Disconnected" (socket.ts connects as soon as it is loaded) */

import { isFromExtension, type ExtensionMessage, type WebviewMessage } from "../../shared/webview.ts";
import { setTransport, type TransportResponse, type TransportSocketHandlers } from "../transport.ts";

interface VsCodeApi {
  postMessage(message: WebviewMessage): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

/** The webview's API. acquireVsCodeApi can be called only once */
export const vscode = acquireVsCodeApi();

const pendingCalls = new Map<number, (response: TransportResponse) => void>();
const sockets = new Map<number, TransportSocketHandlers>();
let nextId = 1;

/** How long a call waits for its result. The extension gives up on the backend after 2 minutes (callTimeoutMs in
    vscode-extension/src/backend.ts) and answers with an error, but its result can still get lost, eg. when the view
    was being moved. Without an end the caller would wait forever: a chat would stop showing new messages */
const callTimeoutMs = 2.5 * 60_000;

window.addEventListener("message", (event: MessageEvent<ExtensionMessage>) => {
  if (!isFromExtension(event, window))
    return;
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
