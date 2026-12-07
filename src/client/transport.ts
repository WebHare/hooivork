/* How the UI reaches the backend: the API calls (api.ts) and the WebSocket (socket.ts) go through a transport.

   In the browser that is fetch and a WebSocket to the page's own origin, with the access token cookie. A host that
   embeds the UI elsewhere (eg. a VS Code webview, whose origin isn't the backend's) can install its own transport
   with setTransport() before anything calls the API or opens the socket, ie. in a module that its entry point
   imports first. */

export interface TransportResponse {
  status: number;
  /** The parsed JSON body, or null if there was none */
  body: unknown;
}

/** A connection carrying the WebSocket's messages, as JSON text */
export interface TransportSocket {
  send(data: string): void;
  close(): void;
}

export interface TransportSocketHandlers {
  onOpen(): void;
  onMessage(data: string): void;
  /** Called once, when the connection is gone or couldn't be made */
  onClose(): void;
}

export interface Transport {
  /** POST /api/<method> with `body` (JSON text) */
  call(method: string, body: string): Promise<TransportResponse>;
  /** Like call, but finished even when the page goes away. No result. The body may be at most 64 KB */
  callWhileLeaving(method: string, body: string): void;
  /** Open the WebSocket (/ws). The handlers must not be called before connect has returned */
  connect(handlers: TransportSocketHandlers): TransportSocket;
}

export const browserTransport: Transport = {
  async call(method, body) {
    const response = await fetch(`/api/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body
    });
    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      //not JSON, eg. the 401 page
    }
    return { status: response.status, body: parsed };
  },

  callWhileLeaving(method, body) {
    void fetch(`/api/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      keepalive: true
    }).catch(() => undefined);
  },

  connect(handlers) {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.onopen = () => handlers.onOpen();
    ws.onmessage = event => handlers.onMessage(String(event.data));
    ws.onclose = () => handlers.onClose();
    return {
      send: data => ws.send(data),
      close: () => ws.close()
    };
  }
};

let current: Transport = browserTransport;
let used = false;

export function getTransport() {
  used = true;
  return current;
}

/** Use another transport. Must be called before the first API call or socket connection */
export function setTransport(transport: Transport) {
  if (used) //eg. a module that the host's transport imports opened the socket first (see vscode/transport.ts)
    console.error("setTransport: the transport was already used. Install it in a module that the entry point imports first, and that imports nothing that talks to the backend");
  current = transport;
}
