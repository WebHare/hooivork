/* Claude's plan usage limits, for the usage meter next to the Send button (see doc/usage.md).

   Claude Code knows the claude.ai subscription's usage windows (5-hour session, weekly, model-specific). The Agent
   SDK gives them through a control request on a running Claude Code process. That method is EXPERIMENTAL (its name
   says so: the SDK may change or drop it), so everything that touches it is in fetchPlanUsage below; when it fails
   or disappears the meter just isn't shown.

   It needs no conversation: fetchPlanUsage starts Claude Code without a prompt (no tokens are used), asks, and stops
   it. That takes under a second. The UsageMonitor does this when the backend starts, every few minutes, shortly after
   a turn ends, and when a browser asks (opening the popup).

   Each Claude account (see accounts.ts) has limits of its own: AccountUsage keeps a UsageMonitor per account. */

import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { EventEmitter } from "node:events";
import * as os from "node:os";
import { severityOf, type UsageReport, type UsageSeverity, type UsageWindow } from "../shared/usage.ts";
import { getClaudeEnv } from "./claude.ts";
import { getAccountConfigDir } from "./accounts.ts";
import { readSettings, settingsEvents, type Settings } from "./settings.ts";
import { defaultAccountId } from "../shared/settings.ts";

/** Gets the raw answer of the SDK's usage request (the `get_usage` control reply). A fake one in the tests */
export type UsageFetcher = () => Promise<unknown>;

const fetchTimeoutMs = 30_000;

/** Ask a Claude Code started just for this, without a prompt, for the plan usage. Uses the SDK's experimental
    usage method; throws if it isn't there (anymore). `env`: Claude Code's environment, for the account (see
    getClaudeEnv); defaults to the default account's */
export async function fetchPlanUsage(env: Record<string, string> = getClaudeEnv()): Promise<unknown> {
  const abort = new AbortController;
  //Claude Code waits for a first message that never comes, and is stopped once it has answered
  const prompt: AsyncIterable<SDKUserMessage> = {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise(resolve => abort.signal.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true }))
    })
  };
  const timer = setTimeout(() => abort.abort(), fetchTimeoutMs);
  try {
    const claude = query({
      prompt,
      options: { abortController: abort, cwd: os.tmpdir(), env, persistSession: false, settingSources: [] }
    });
    const ask = (claude as unknown as Record<string, unknown>).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if (typeof ask !== "function")
      throw new Error("This version of the Agent SDK can't report the plan usage");
    const aborted = new Promise<never>((_resolve, reject) => abort.signal.addEventListener("abort", () => reject(new Error("Claude Code didn't report the usage in time")), { once: true }));
    return await Promise.race([(ask as (opts: { skipBehaviors: boolean }) => Promise<unknown>).call(claude, { skipBehaviors: true }), aborted]);
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

const severities: UsageSeverity[] = ["normal", "warning", "critical"];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function makeWindow(kind: string, group: string, label: string, percent: number, resetsAt: unknown, severity?: unknown): UsageWindow {
  const clamped = Math.min(Math.max(percent, 0), 100);
  return {
    kind,
    group,
    label,
    percent: clamped,
    resetsAt: asString(resetsAt),
    severity: severities.includes(severity as UsageSeverity) ? severity as UsageSeverity : severityOf(clamped)
  };
}

const kindLabels: Record<string, string> = { session: "Session (5h)", weekly_all: "Weekly (7d)" };

/** The windows from the server's own rows (`limits`): which windows apply, their order and severity are the server's */
function windowsFromLimits(limits: unknown[]): UsageWindow[] {
  return limits.flatMap(item => {
    const row = asRecord(item);
    const percent = asNumber(row?.percent);
    if (!row || percent === null)
      return [];
    const kind = asString(row.kind) || "other";
    const group = asString(row.group) || kind;
    const scope = asRecord(row.scope);
    const scopeName = asString(asRecord(asRecord(scope?.model))?.display_name) || asString(asRecord(asRecord(scope?.surface))?.display_name);
    const groupLabel = group === "weekly" ? "Weekly" : group === "session" ? "Session" : group;
    const label = scopeName ? `${groupLabel} · ${scopeName}` : kindLabels[kind] ?? groupLabel;
    return [makeWindow(kind, group, label, percent, row.resets_at, row.severity)];
  });
}

/** The windows from the named fields, for an answer without `limits` */
function windowsFromFields(limits: Record<string, unknown>): UsageWindow[] {
  const named: Array<[string, string, string, string]> = [
    ["five_hour", "session", "session", "Session (5h)"],
    ["seven_day", "weekly_all", "weekly", "Weekly (7d)"],
    ["seven_day_opus", "weekly_scoped", "weekly", "Weekly · Opus"],
    ["seven_day_sonnet", "weekly_scoped", "weekly", "Weekly · Sonnet"]
  ];
  const windows = named.flatMap(([field, kind, group, label]) => {
    const window = asRecord(limits[field]);
    const percent = asNumber(window?.utilization);
    return window && percent !== null ? [makeWindow(kind, group, label, percent, window.resets_at)] : [];
  });
  for (const item of Array.isArray(limits.model_scoped) ? limits.model_scoped : []) {
    const window = asRecord(item);
    const percent = asNumber(window?.utilization);
    if (window && percent !== null)
      windows.push(makeWindow("weekly_scoped", "weekly", `Weekly · ${asString(window.display_name) || "model"}`, percent, window.resets_at));
  }
  return windows;
}

/** Turn the SDK's answer into what the browser shows. Reads it defensively: its shape may change */
export function toUsageReport(answer: unknown, fetched = new Date): UsageReport {
  const root = asRecord(answer);
  const limits = asRecord(root?.rate_limits);
  const available = root?.rate_limits_available === true && limits !== null;
  const windows = !limits ? [] : Array.isArray(limits.limits) ? windowsFromLimits(limits.limits) : windowsFromFields(limits);
  const extra = asRecord(limits?.extra_usage);
  return {
    available,
    subscription: asString(root?.subscription_type),
    windows,
    extraUsage: extra?.is_enabled === true
      ? { usedCredits: asNumber(extra.used_credits), monthlyLimit: asNumber(extra.monthly_limit), currency: asString(extra.currency) }
      : null,
    fetched: fetched.toISOString(),
    error: ""
  };
}

export interface UsageMonitorOptions {
  fetch?: UsageFetcher;
  /** How often to fetch the usage while plan limits apply */
  intervalMs?: number;
  /** How often to look again when they don't (API key) or fetching fails */
  idleIntervalMs?: number;
  /** After a turn ends: wait this long (more turns may end), and don't fetch more often than minGapMs */
  afterTurnMs?: number;
  minGapMs?: number;
}

/** Keeps the latest usage report. Emits "changed" (UsageReport) when it was fetched again */
export class UsageMonitor extends EventEmitter {
  private fetcher: UsageFetcher;
  private intervalMs: number;
  private idleIntervalMs: number;
  private afterTurnMs: number;
  private minGapMs: number;
  private report: UsageReport | null = null;
  private running: Promise<UsageReport> | null = null;
  private lastFetch = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(options: UsageMonitorOptions = {}) {
    super();
    this.fetcher = options.fetch ?? fetchPlanUsage;
    this.intervalMs = options.intervalMs ?? 3 * 60_000;
    this.idleIntervalMs = options.idleIntervalMs ?? 30 * 60_000;
    this.afterTurnMs = options.afterTurnMs ?? 5_000;
    this.minGapMs = options.minGapMs ?? 60_000;
  }

  /** The latest report, null before the first fetch finished */
  get current(): UsageReport | null {
    return this.report;
  }

  start() {
    void this.refresh();
  }

  stop() {
    this.stopped = true;
    if (this.timer)
      clearTimeout(this.timer);
  }

  /** A turn ended: it used some of the limits. Fetch again shortly, but not more often than every minGapMs */
  turnEnded() {
    this.schedule(Math.max(this.afterTurnMs, this.lastFetch + this.minGapMs - Date.now()));
  }

  /** Fetch the usage now (one fetch at a time: a refresh while one runs gets that one's result) */
  refresh(): Promise<UsageReport> {
    this.running ??= this.fetchReport().finally(() => this.running = null);
    return this.running;
  }

  private async fetchReport(): Promise<UsageReport> {
    this.lastFetch = Date.now();
    try {
      this.report = toUsageReport(await this.fetcher());
    } catch (e) {
      //Keep showing what we had, with the error
      this.report = { ...this.report ?? { available: false, subscription: "", windows: [], extraUsage: null }, fetched: new Date().toISOString(), error: (e as Error).message };
    }
    this.emit("changed", this.report);
    this.schedule(this.report.available && !this.report.error ? this.intervalMs : this.idleIntervalMs);
    return this.report;
  }

  private schedule(delayMs: number) {
    if (this.stopped)
      return;
    if (this.timer)
      clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, Math.max(delayMs, 0));
    this.timer.unref();
  }
}

export interface AccountUsageOptions {
  /** Fetches the usage with an account's configuration folder (undefined: the default account's). The tests pass a
      fake one */
  fetchFor?: (configDir: string | undefined) => Promise<unknown>;
  monitor?: Omit<UsageMonitorOptions, "fetch">;
}

/** The usage of every Claude account: a UsageMonitor per account (the default one has id ""), kept in step with the
    accounts in the settings. Emits "changed" (accountId, UsageReport) when an account's usage was fetched again */
export class AccountUsage extends EventEmitter {
  private monitors = new Map<string, { monitor: UsageMonitor; configDir: string | undefined }>();
  private stopped = false;
  private onSettings = (settings: Settings) => this.sync(settings);
  private options: AccountUsageOptions;

  constructor(options: AccountUsageOptions = {}) {
    super();
    this.options = options;
  }

  async start() {
    settingsEvents.on("changed", this.onSettings);
    this.sync(await readSettings());
  }

  stop() {
    this.stopped = true;
    settingsEvents.off("changed", this.onSettings);
    for (const { monitor } of this.monitors.values())
      monitor.stop();
  }

  /** Start a monitor for each new account, stop those of removed accounts, fetch again for an account whose folder
      changed */
  private sync(settings: Settings) {
    if (this.stopped)
      return;
    const accounts = new Map<string, string | undefined>([[defaultAccountId, undefined]]);
    for (const account of settings.accounts)
      accounts.set(account.id, getAccountConfigDir(settings, account.id));
    for (const [id, entry] of this.monitors)
      if (!accounts.has(id)) {
        entry.monitor.stop();
        this.monitors.delete(id);
      }
    for (const [id, configDir] of accounts) {
      const existing = this.monitors.get(id);
      if (existing) {
        if (existing.configDir !== configDir) {
          existing.configDir = configDir;
          void existing.monitor.refresh();
        }
        continue;
      }
      const entry = { configDir, monitor: null as unknown as UsageMonitor };
      const fetchFor = this.options.fetchFor ?? (dir => fetchPlanUsage(getClaudeEnv(dir)));
      entry.monitor = new UsageMonitor({ ...this.options.monitor, fetch: () => fetchFor(entry.configDir) });
      entry.monitor.on("changed", (report: UsageReport) => this.emit("changed", id, report));
      this.monitors.set(id, entry);
      entry.monitor.start();
    }
  }

  /** The latest report of every account, by account id. null for an account whose first fetch didn't finish yet */
  current(): Record<string, UsageReport | null> {
    return Object.fromEntries([...this.monitors].map(([id, { monitor }]) => [id, monitor.current]));
  }

  /** Fetch an account's usage now. Null for an unknown account */
  async refresh(accountId: string): Promise<UsageReport | null> {
    return await this.monitors.get(accountId)?.monitor.refresh() ?? null;
  }

  /** A turn of a conversation of this account ended: fetch its usage again shortly */
  turnEnded(accountId: string) {
    this.monitors.get(accountId)?.monitor.turnEnded();
  }
}
