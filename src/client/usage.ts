/* Claude's plan usage limits of each account (see server/usage.ts), for the usage meter and the accounts' usage in the
   settings and the workspace dialog. Fetched when the WebSocket connects, and pushed by the backend whenever it
   fetched an account's usage again */

import { useSyncExternalStore } from "react";
import type { UsageReport } from "../shared/usage.ts";
import { api } from "./api.ts";
import { socket } from "./socket.ts";

/** By account id, "" for the default account */
let current: Readonly<Record<string, UsageReport | null>> = {};
const listeners = new Set<() => void>();

function set(usage: Readonly<Record<string, UsageReport | null>>) {
  current = usage;
  for (const listener of [...listeners])
    listener();
}

function setAccount(account: string, usage: UsageReport | null) {
  set({ ...current, [account]: usage });
}

socket.subscribe(msg => {
  if (msg.type === "usage")
    setAccount(msg.account, msg.usage);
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

/** The latest usage report of an account ("" for the default account), null while it isn't known */
export function useUsage(account: string): UsageReport | null {
  return useSyncExternalStore(subscribe, () => current[account] ?? null);
}

/** The latest usage reports of all accounts, by account id */
export function useAllUsage(): Readonly<Record<string, UsageReport | null>> {
  return useSyncExternalStore(subscribe, () => current);
}

/** Fetch an account's usage again now. The new report arrives through the push as well */
export async function refreshUsage(account: string) {
  setAccount(account, await api.refreshUsage({ account }));
}
