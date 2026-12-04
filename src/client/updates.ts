/* The update status of Hooivork's own checkout (see server/updates.ts), for the update indicator in the toolbar.
   Fetched when the WebSocket connects, and pushed by the backend whenever it changed */

import { useSyncExternalStore } from "react";
import type { UpdateStatus } from "../shared/updates.ts";
import { api } from "./api.ts";
import { socket } from "./socket.ts";

let current: UpdateStatus | null = null;
const listeners = new Set<() => void>();

function set(status: UpdateStatus | null) {
  current = status;
  for (const listener of [...listeners])
    listener();
}

socket.subscribe(msg => {
  if (msg.type === "updates")
    set(msg.status);
});
socket.onConnection(connected => {
  if (connected)
    api.getUpdateStatus().then(set, () => { });
});
if (socket.connected)
  api.getUpdateStatus().then(set, () => { });

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The latest update status, null when Hooivork doesn't run from a git checkout or it isn't known yet */
export function useUpdateStatus(): UpdateStatus | null {
  return useSyncExternalStore(subscribe, () => current);
}

/** Look again now (and fetch). The new status arrives through the push as well */
export async function refreshUpdateStatus() {
  set(await api.refreshUpdateStatus());
}
