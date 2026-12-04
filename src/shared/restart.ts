/* Restarting the backend: a request for it from Claude (the restart_hooivork tool, see server/restart.ts), and what
   a restart would interrupt */

/** Claude asked the user to restart the backend. The dialog shows it in every browser until it is answered */
export interface RestartRequest {
  id: string;
  /** Why, in Claude's words */
  reason: string;
  /** The conversation that asked, and its name and the title of its workspace */
  taskId: string;
  convId: string;
  conversation: string;
  workspace: string;
  /** When it was asked (ISO) */
  requested: string;
}

/** What a restart would cut off now */
export interface RestartImpact {
  /** The Claude conversations with a running turn, or a background task (Claude Code's) that still runs */
  conversations: Array<{ taskId: string; convId: string; name: string; workspace: string }>;
  /** The number of terminals whose shell is running a command */
  terminals: number;
}
