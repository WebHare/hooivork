/* The plugins (see server/plugins.ts) for the whole UI: which exist, which are enabled, their settings and the items
   they add to a workspace's context menu, and the editors they add. Fetched when the WebSocket connects, and again when the backend says they
   changed (also when that happens in another browser) */

import { useSyncExternalStore } from "react";
import { api, type PluginInfo } from "./api.ts";
import { socket } from "./socket.ts";

let current: PluginInfo[] = [];
const listeners = new Set<() => void>();

function set(plugins: PluginInfo[]) {
  current = plugins;
  for (const listener of [...listeners])
    listener();
}

function fetchPlugins() {
  api.listPlugins().then(set, () => { }); //on failure we keep what we have
}

socket.subscribe(msg => {
  if (msg.type === "plugins")
    fetchPlugins();
});
socket.onConnection(connected => {
  if (connected)
    fetchPlugins(); //we may have missed a change
});
if (socket.connected)
  fetchPlugins();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function usePlugins(): PluginInfo[] {
  return useSyncExternalStore(subscribe, () => current);
}

/** The plugins as they are now, outside React */
export function getPlugins(): PluginInfo[] {
  return current;
}

/** Enable or disable a plugin, or replace its settings. Resolves when it applies */
export async function updatePlugin(change: { name: string; enabled?: boolean; settings?: Record<string, unknown> }) {
  await api.updatePlugin(change);
  set(await api.listPlugins());
}
