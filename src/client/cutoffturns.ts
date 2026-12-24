/* The conversations whose turn was cut off when the backend stopped, for the question whether to resume them (see
   "Resume" in doc/conversations.md and ResumeTurnsDialog). Fetched when we connect, so after every start of the
   backend, and while the question is open whenever something changed: it may have been answered in another browser,
   or a conversation was resumed or dismissed by hand */

import { useSyncExternalStore } from "react";
import type { CutOffTurn } from "../shared/restart.ts";
import { api } from "./api.ts";
import { socket } from "./socket.ts";

let current: CutOffTurn[] = [];
const listeners = new Set<() => void>();

function set(turns: CutOffTurn[]) {
  if (!turns.length && !current.length)
    return;
  current = turns;
  for (const listener of [...listeners])
    listener();
}

function fetch() {
  api.getCutOffTurns().then(set, () => { });
}

socket.subscribe(msg => {
  if (msg.type === "changed" && current.length)
    fetch();
});
socket.onConnection(connected => {
  if (connected)
    fetch();
});
if (socket.connected)
  fetch();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The conversations to ask about, none when there is nothing to ask */
export function useCutOffTurns(): CutOffTurn[] {
  return useSyncExternalStore(subscribe, () => current);
}

/** Resume them all, or leave them as they are. Throws when some couldn't be resumed: those are still asked about */
export async function answerCutOffTurns(resume: boolean) {
  try {
    await api.answerCutOffTurns({ resume });
    set([]);
  } catch (e) {
    fetch();
    throw e;
  }
}
