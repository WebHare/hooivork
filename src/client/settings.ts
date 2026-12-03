/* The global settings (see shared/settings.ts) for the whole UI. They're fetched when the WebSocket connects, and
   pushed by the backend when they change, also when that happens in another browser */

import { useSyncExternalStore } from "react";
import { defaultSettings, type Settings } from "../shared/settings.ts";
import { api } from "./api.ts";
import { socket } from "./socket.ts";

let current: Settings = defaultSettings;
const listeners = new Set<() => void>();

function set(settings: Settings) {
  //A backend that is older than the UI (eg. not restarted yet after an update) doesn't send the newer settings: they
  //have their default
  current = { ...defaultSettings, ...settings };
  for (const listener of [...listeners])
    listener();
}

socket.subscribe(msg => {
  if (msg.type === "settings")
    set(msg.settings);
});
socket.onConnection(connected => {
  if (connected)
    api.getSettings().then(set, () => { }); //we may have missed a change. On failure we keep what we have
});
if (socket.connected)
  api.getSettings().then(set, () => { });

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, () => current);
}

/** The settings as they are now, outside React */
export function getSettings(): Settings {
  return current;
}

/** Change settings. Resolves when the backend has stored them */
export async function saveSettings(changes: Partial<Settings>) {
  set(await api.updateSettings(changes));
}
