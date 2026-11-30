/* Claude's plan usage limits (see server/usage.ts), for the usage meter. Fetched when the WebSocket connects, and
   pushed by the backend whenever it fetched them again */

import { useSyncExternalStore } from "react";
import type { UsageReport } from "../shared/usage.ts";
import { api } from "./api.ts";
import { socket } from "./socket.ts";

let current: UsageReport | null = null;
const listeners = new Set<() => void>();

function set(usage: UsageReport | null) {
  current = usage;
  for (const listener of [...listeners])
    listener();
}

socket.subscribe(msg => {
  if (msg.type === "usage")
    set(msg.usage);
});
socket.onConnection(connected => {
  if (connected)
    api.getUsage().then(set, () => { });
});
if (socket.connected)
  api.getUsage().then(set, () => { });

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The latest usage report, null while it isn't known */
export function useUsage(): UsageReport | null {
  return useSyncExternalStore(subscribe, () => current);
}

/** Fetch the usage again now. The new report arrives through the push as well */
export async function refreshUsage() {
  set(await api.refreshUsage());
}
