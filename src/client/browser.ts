/* The conversations' open browsers (see doc/browser.md), as the backend pushes them (browser.state). Fetched again on
   every (re)connect, so a browser that opened or closed while we were away is right again */

import { useEffect, useState } from "react";
import type { BrowserState } from "../shared/browser.ts";
import { api } from "./api.ts";
import { socket } from "./socket.ts";

const states = new Map<string, BrowserState>();
const listeners = new Set<() => void>();

function changed() {
  for (const listener of [...listeners])
    listener();
}

async function fetchAll() {
  try {
    const list = await api.listBrowsers();
    states.clear();
    for (const state of list)
      states.set(state.convId, state);
    changed();
  } catch {
    //an older backend, or we're offline: the next connect tries again
  }
}

socket.subscribe(msg => {
  if (msg.type !== "browser.state")
    return;
  if (msg.state)
    states.set(msg.convId, msg.state);
  else
    states.delete(msg.convId);
  changed();
});
socket.onConnection(connected => {
  if (connected)
    void fetchAll();
});
if (socket.connected)
  void fetchAll();

/** The state of a conversation's browser, null while it isn't open */
export function useBrowserState(convId: string | undefined): BrowserState | null {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const listener = () => setVersion(version => version + 1);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);
  return (convId && states.get(convId)) || null;
}
