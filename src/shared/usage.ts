/* Claude's plan usage limits (the claude.ai subscription's 5-hour session window, the weekly window and the
   model-specific ones), as the backend reports them to the browser. See server/usage.ts and doc/usage.md */

/** How close a window is to its limit: the server's reading where it gives one, else from the percentage */
export type UsageSeverity = "normal" | "warning" | "critical";

/** One usage window, eg. the 5-hour session, the weekly window or the weekly window of one model */
export interface UsageWindow {
  /** What kind of window: "session", "weekly_all", "weekly_scoped", or another kind the server reports */
  kind: string;
  /** The group it is shown in: "session" or "weekly" (or another group the server reports) */
  group: string;
  /** For display, eg. "Session (5h)", "Weekly (7d)" or "Weekly · Fable" */
  label: string;
  /** Share of the window used, 0-100 */
  percent: number;
  /** When the window resets (ISO date), "" if unknown */
  resetsAt: string;
  severity: UsageSeverity;
}

export interface UsageReport {
  /** Plan limits apply: Claude Code is logged in with a claude.ai subscription. False for an API key, Bedrock,
      Vertex... Then there is nothing to show */
  available: boolean;
  /** The subscription type, eg. "pro", "max" or "team". "" if unknown */
  subscription: string;
  /** The windows, in the server's order: the session window first, then the weekly ones */
  windows: UsageWindow[];
  /** Extra usage (paid overage) for the billing period, when the plan has it enabled */
  extraUsage: { usedCredits: number | null; monthlyLimit: number | null; currency: string } | null;
  /** When this was fetched (ISO date) */
  fetched: string;
  /** Why the last attempt to fetch it failed ("" if it didn't). The windows are then those of the last success */
  error: string;
}

/** Severity from a percentage, for a window the server didn't grade */
export function severityOf(percent: number): UsageSeverity {
  return percent >= 90 ? "critical" : percent >= 75 ? "warning" : "normal";
}

/** How long the windows of a group last. The server doesn't say, so only the groups we know */
const windowLengthsMs: Record<string, number> = { session: 5 * 60 * 60_000, weekly: 7 * 24 * 60 * 60_000 };

/** How far into its window `now` is, 0-100: where the usage would be if it were spread evenly over the window. The
    start is estimated as the reset time minus the window's length. null if that's unknown (a group of unknown
    length, no reset time) or `now` is outside the window */
export function windowPace(window: UsageWindow, now: number): number | null {
  const length = windowLengthsMs[window.group];
  const resetsAt = Date.parse(window.resetsAt);
  if (!length || Number.isNaN(resetsAt))
    return null;
  const elapsed = now - (resetsAt - length);
  return elapsed < 0 || elapsed > length ? null : elapsed / length * 100;
}
