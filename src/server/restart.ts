/* Restarting the backend through the launcher (launcher.ts, see "Restarting the backend" in doc/architecture.md).

   Only when the backend runs under the launcher: then it has an IPC channel to it (process.send). Started directly
   (`node src/server/main.ts`) nothing would start it again, so it can't restart itself. */

import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { RestartRequest } from "../shared/restart.ts";
import type { LauncherMessage } from "./launcher.ts";

let stopBackend: (() => void) | null = null;
let restarting = false;
/** Claude's request to restart, until the user answers it. Only in memory: a restart answers it */
let request: RestartRequest | null = null;
/** Tells the tool call that asked how the request was answered, unless it was by restarting */
let answerRequest: ((answer: RestartAnswer) => void) | null = null;

/** How a request was answered, when the backend didn't restart. cancelled: the user cancelled it. replaced: a newer
    request replaced it. withdrawn: the tool call that asked was aborted (eg. its turn was stopped); the dialog stays */
export type RestartAnswer = "cancelled" | "replaced" | "withdrawn";

/** "request" (RestartRequest | null): Claude asked for a restart, or its request was answered */
export const restartEvents = new EventEmitter();

/** Called by main.ts: how to stop the backend (the same as on SIGTERM) */
export function setStopBackend(stop: (() => void) | null) {
  stopBackend = stop;
}

/** Whether the backend can restart itself: it runs under the launcher, and the channel to it is still open */
export function canRestart(): boolean {
  return typeof process.send === "function" && process.connected && stopBackend !== null;
}

/** Claude's pending request to restart, null if there is none */
export function getRestartRequest(): RestartRequest | null {
  return request;
}

/** Claude asks the user to restart the backend (the restart_hooivork tool): every browser shows a dialog for it. A
    newer request replaces an older one. `answer` resolves when the user cancels it, a newer request replaces it, or
    `signal` aborts; when the user restarts, it never does (the backend stops) */
export function requestRestart(details: Omit<RestartRequest, "id" | "requested">, signal?: AbortSignal): { request: RestartRequest; answer: Promise<RestartAnswer> } {
  if (!canRestart())
    throw new Error("Hooivork's backend wasn't started by its launcher, so it can't restart itself. Ask the user to restart Hooivork by hand.");
  answerRequest?.("replaced");
  const current: RestartRequest = { ...details, id: randomUUID(), requested: new Date().toISOString() };
  request = current;
  const answer = new Promise<RestartAnswer>(resolve => {
    const onAbort = () => finish("withdrawn");
    const finish = (result: RestartAnswer) => {
      signal?.removeEventListener("abort", onAbort);
      if (answerRequest === finish)
        answerRequest = null;
      resolve(result);
    };
    answerRequest = finish;
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  restartEvents.emit("request", current);
  return { request: current, answer };
}

/** The user cancelled the request (in any browser): the tool call that asked is told */
export function dismissRestartRequest(id: string) {
  if (request?.id !== id)
    return;
  request = null;
  answerRequest?.("cancelled");
  restartEvents.emit("request", null);
}

/** Ask the launcher to start the backend again, and stop. Resolves before stopping, so an API call that asked for it
    can still answer */
export async function restartBackend() {
  if (!canRestart())
    throw new Error("Hooivork can't restart itself: its backend wasn't started by its launcher (npm run dev, npm start or hooivork). Restart it by hand");
  if (restarting)
    return;
  restarting = true;
  const msg: LauncherMessage = { type: "restart" };
  try {
    //Stop only once the launcher has the message: process.exit() could drop it otherwise
    await new Promise<void>((resolve, reject) => process.send!(msg, undefined, {}, e => e ? reject(e) : resolve()));
  } catch (e) {
    restarting = false;
    throw new Error(`Cannot ask the launcher to restart the backend: ${(e as Error).message}`);
  }
  setTimeout(() => stopBackend!(), 200); //time to answer the request
}
