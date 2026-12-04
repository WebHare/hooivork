/* Restarting the backend (see "Restarting the backend" in doc/architecture.md): Claude's pending request for it,
   pushed by the backend, and what a restart would interrupt */

import { useEffect, useState, useSyncExternalStore } from "react";
import type { ClientCommand } from "../shared/commands.ts";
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

/** The question of the /restart command (askToRestart) while its dialog is shown, null if there is none */
export type RestartQuestion = { answer: (restart: boolean) => void };
let question: RestartQuestion | null = null;

function setQuestion(value: RestartQuestion | null) {
  question = value;
  for (const listener of [...listeners])
    listener();
}

/** The /restart command's open question, shown by RestartRequestDialog */
export function useRestartQuestion(): RestartQuestion | null {
  return useSyncExternalStore(subscribe, () => question);
}

/** Ask in the restart dialog whether to restart the backend. Resolves true for Restart now, false for Cancel */
export function askToRestart(): Promise<boolean> {
  question?.answer(false);
  return new Promise(resolve => {
    const asked: RestartQuestion = {
      answer: restart => {
        if (question === asked)
          setQuestion(null);
        resolve(restart);
      }
    };
    setQuestion(asked);
  });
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

type About = Awaited<ReturnType<typeof api.getAbout>>;

/** What a restart does, for the question whether to restart */
export const restartWarning = "Every shell is ended (its terminal can be resumed) and running Claude turns are cut off (their conversations can be continued).";

/** Wait for the backend that replaces the one that started at `startedAt` (it answers with a different start time).
    Returns its About, null when none answered within a minute */
export async function waitForNewBackend(startedAt: string): Promise<About | null> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    try {
      const now = await api.getAbout();
      if (now.startedAt !== startedAt)
        return now;
    } catch {
      //still stopping or starting
    }
  }
  return null;
}

/** The /restart command: restart the backend, right away when nothing is working, otherwise only after you confirm.
    `beforeRestart` runs once it's decided (eg. to clear the message box). Then reloads the page, once the new backend
    answers. Returns false when you cancelled */
export async function restartFromCommand(beforeRestart: () => Promise<void>): Promise<boolean> {
  const [about, impact] = await Promise.all([api.getAbout(), api.getRestartImpact()]);
  if (!about.canRestart)
    throw new Error("Hooivork's backend wasn't started by its launcher (npm run dev, npm start or hooivork), so it can't restart itself. Restart it by hand.");
  if ((impact.conversations.length || impact.terminals) && !await askToRestart())
    return false;
  await beforeRestart();
  await api.restartBackend();
  if (!await waitForNewBackend(about.startedAt))
    throw new Error("The backend didn't come back within a minute. Look at the output of the terminal it runs in.");
  location.reload();
  return true;
}

/** The /restart command (see hooivork.yaml): restarts the backend and reloads the page, see restartFromCommand */
export const restartCommand: ClientCommand = async ({ clearDraft }) => {
  await restartFromCommand(clearDraft);
};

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
