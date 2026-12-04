/* Restarting the backend through the launcher (launcher.ts, see "Restarting the backend" in doc/architecture.md).

   Only when the backend runs under the launcher: then it has an IPC channel to it (process.send). Started directly
   (`node src/server/main.ts`) nothing would start it again, so it can't restart itself. */

import type { LauncherMessage } from "./launcher.ts";

let stopBackend: (() => void) | null = null;
let restarting = false;

/** Called by main.ts: how to stop the backend (the same as on SIGTERM) */
export function setStopBackend(stop: (() => void) | null) {
  stopBackend = stop;
}

/** Whether the backend can restart itself: it runs under the launcher, and the channel to it is still open */
export function canRestart(): boolean {
  return typeof process.send === "function" && process.connected && stopBackend !== null;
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
