/* Restarting the backend (see "Restarting the backend" in doc/architecture.md): what a restart would interrupt */

import { useEffect, useState } from "react";
import type { RestartImpact } from "../shared/restart.ts";
import { api } from "./api.ts";
import { socket } from "./socket.ts";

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

/** What a restart would interrupt, as a sentence */
export function describeRestartImpact(impact: RestartImpact): string {
  const parts: string[] = [];
  if (impact.conversations.length)
    parts.push(`${impact.conversations.length} conversation${impact.conversations.length === 1 ? " is" : "s are"} still working`);
  if (impact.terminals)
    parts.push(`${impact.terminals} terminal${impact.terminals === 1 ? " is" : "s are"} running a command`);
  return parts.length ? `${parts.join(" and ")}: a restart would interrupt ${impact.conversations.length + impact.terminals === 1 ? "it" : "them"}.` : "Nothing is working right now: a restart interrupts no conversation or command.";
}
