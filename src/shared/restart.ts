/* Restarting the backend (see server/restart.ts): what a restart would interrupt */

/** What a restart would cut off now */
export interface RestartImpact {
  /** The Claude conversations with a running turn, or a background task (Claude Code's) that still runs */
  conversations: Array<{ taskId: string; convId: string; name: string; workspace: string }>;
  /** The number of terminals whose shell is running a command */
  terminals: number;
}
