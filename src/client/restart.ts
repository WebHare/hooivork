/* Restarting the backend (see "Restarting the backend" in doc/architecture.md): Claude's pending request for it,
   pushed by the backend, and what a restart would interrupt */

import { useEffect, useState, useSyncExternalStore } from "react";
import type { RestartImpact, RestartRequest } from "../shared/restart.ts";
import { api } from "./api.ts";
import { socket } from "./socket.ts";

let current: RestartRequest | null = null;
const listeners = new Set<() => void>();

function set(request: RestartRequest | null) {
  current = request;
  for (const listener of [...listeners])
    listener();
}

socket.subscribe(msg => {
  if (msg.type === "restart.request")
    set(msg.request);
});
socket.onConnection(connected => {
  if (connected)
    api.getRestartRequest().then(set, () => { });
});
if (socket.connected)
  api.getRestartRequest().then(set, () => { });

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Claude's pending request to restart the backend, null if there is none */
export function useRestartRequest(): RestartRequest | null {
  return useSyncExternalStore(subscribe, () => current);
}

/** Restart the backend for Claude's request: it is answered, here right away (the new backend has no request) */
export async function restartForRequest() {
  await api.restartBackend();
  set(null);
}

/** Cancel Claude's request, in every browser */
export async function cancelRestartRequest(request: RestartRequest) {
  set(null);
  await api.dismissRestartRequest({ id: request.id });
}

/** What a restart would interrupt now, kept up to date while the component is shown (null until it is known) */
export function useRestartImpact(): RestartImpact | null {
  const [impact, setImpact] = useState<RestartImpact | null>(null);
  useEffect(() => {
    let alive = true;
    const fetch = () => api.getRestartImpact().then(result => alive && setImpact(result), () => { });
    fetch();
    //A turn or a command started or ended: the statuses changed
    const unsubscribe = socket.subscribe(msg => {
      if (msg.type === "changed")
        fetch();
    });
    const unsubscribeConnection = socket.onConnection(connected => {
      if (connected)
        fetch();
    });
    return () => {
      alive = false;
      unsubscribe();
      unsubscribeConnection();
    };
  }, []);
  return impact;
}

/** What a restart would interrupt, as a sentence. `besides`: what isn't counted, eg. "Besides the conversation
    that asked" */
export function describeRestartImpact(impact: RestartImpact, besides = ""): string {
  const parts: string[] = [];
  if (impact.conversations.length)
    parts.push(`${impact.conversations.length} conversation${impact.conversations.length === 1 ? " is" : "s are"} still working`);
  if (impact.terminals)
    parts.push(`${impact.terminals} terminal${impact.terminals === 1 ? " is" : "s are"} running a command`);
  if (besides)
    return parts.length ? `${besides}, ${parts.join(" and ")}: a restart would interrupt ${impact.conversations.length + impact.terminals === 1 ? "it" : "them"} too.` : `${besides}, nothing is working right now.`;
  return parts.length ? `${parts.join(" and ")}: a restart would interrupt ${impact.conversations.length + impact.terminals === 1 ? "it" : "them"}.` : "Nothing is working right now: a restart interrupts no conversation or command.";
}
