/* Unread conversations: a conversation becomes unread when a turn ends while nobody is looking at it (no browser
   shows it in a visible tab), and read again when someone looks at it. For a Claude conversation a turn is one
   prompt and its answer; for a terminal it is a command, or the shell exiting by itself. A blocker that is resolved
   or stopped (see blockers.ts) makes its conversation unread too. Sending a message also
   marks a Claude conversation read (see api.ts). The flag is stored in workspaces.yml, so it survives a restart. */

import type { EventEmitter } from "node:events";
import { setUnread } from "./state.ts";

/** Who is looking at which conversation: the push server */
export interface Viewers {
  /** Whether a browser shows this conversation in a visible tab */
  isSeen(convId: string): boolean;
  /** "seen" (convId): a browser started showing the conversation in a visible tab */
  on(event: "seen", listener: (convId: string) => void): unknown;
}

function report(e: Error) {
  console.error(`Cannot update the unread flag: ${e.message}`);
}

/** `runners` emit "turnEnded" (workspaceId, convId): the ConversationRunner and the TerminalRunner. Or "unblocked"
    (workspaceId, convId): the BlockerRunner, when a blocker was resolved or stopped */
export function trackUnread(runners: EventEmitter[], viewers: Viewers) {
  for (const runner of runners) {
    for (const event of ["turnEnded", "unblocked"])
      runner.on(event, (_workspaceId: string, convId: string) => {
        if (!viewers.isSeen(convId))
          setUnread(convId, true).catch(report);
      });
  }
  viewers.on("seen", convId => setUnread(convId, false).catch(report));
}
