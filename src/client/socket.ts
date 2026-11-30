/* The WebSocket to the backend (see shared/protocol.ts), shared by the whole UI. It reconnects by itself.
   Subscriptions live in the backend per connection, so whoever watches something sends that again in onConnect */

import type { ClientMessage, ServerMessage } from "../shared/protocol.ts";

type MessageListener = (msg: ServerMessage) => void;
type ConnectionListener = (connected: boolean) => void;

const messageListeners = new Set<MessageListener>();
const connectionListeners = new Set<ConnectionListener>();
let ws: WebSocket | null = null;
let connected = false;
let closed = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function setConnected(value: boolean) {
  if (connected === value)
    return;
  connected = value;
  for (const listener of [...connectionListeners])
    listener(value);
}

function connect() {
  const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws = socket;
  socket.onopen = () => setConnected(true);
  socket.onmessage = event => {
    const msg = JSON.parse(String(event.data)) as ServerMessage;
    for (const listener of [...messageListeners])
      listener(msg);
  };
  socket.onclose = () => {
    if (ws !== socket)
      return;
    ws = null;
    setConnected(false);
    if (!closed)
      retryTimer = setTimeout(connect, 1500);
  };
}

export const socket = {
  get connected() {
    return connected;
  },
  /** Send a message. It is dropped when we're not connected: send what must survive again in onConnection */
  send(msg: ClientMessage) {
    if (ws && connected)
      ws.send(JSON.stringify(msg));
  },
  /** Listen to the backend's messages. Returns the function to stop listening */
  subscribe(listener: MessageListener) {
    messageListeners.add(listener);
    return () => void messageListeners.delete(listener);
  },
  /** Listen to connecting and disconnecting. Returns the function to stop listening */
  onConnection(listener: ConnectionListener) {
    connectionListeners.add(listener);
    return () => void connectionListeners.delete(listener);
  }
};

connect();

//When Vite hot-replaces this module, don't leave the old connection behind
import.meta.hot?.dispose(() => {
  closed = true;
  clearTimeout(retryTimer);
  ws?.close();
});
