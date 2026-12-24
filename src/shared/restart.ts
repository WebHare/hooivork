/* Restarting the backend: a request for it from Claude (the restart_hooivork tool, see server/restart.ts), and what
   a restart would interrupt */

/** Claude asked the user to restart the backend. The dialog shows it in every browser until it is answered */
export interface RestartRequest {
  id: string;
  /** Why, in Claude's words */
  reason: string;
  /** The conversation that asked, and its name and the title of its workspace */
  workspaceId: string;
  convId: string;
  conversation: string;
  workspaceTitle: string;
  /** When it was asked (ISO) */
  requested: string;
}

/** A conversation whose turn was cut off when the backend stopped, for the question whether to resume them (see
    "Resume" in doc/conversations.md) */
export interface CutOffTurn {
  workspaceId: string;
  convId: string;
  name: string;
  workspaceTitle: string;
}

/** What Claude is told when you choose to resume the turns that were cut off */
export const resumeCutOffPrompt = "Hooivork was restarted while you were working, which cut off your turn. Go on where you left off. If you were waiting for an answer from me, ask again.";

/** What a restart would cut off now */
export interface RestartImpact {
  /** The Claude conversations with a running turn, or a background task (Claude Code's) that still runs */
  conversations: Array<{ workspaceId: string; convId: string; name: string; workspaceTitle: string }>;
}
