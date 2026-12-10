/* Tests for Claude's plan usage limits (usage.ts): reading the SDK's answer, and when the monitor fetches it. With a
   fake fetcher: the real one starts Claude Code */

import assert from "node:assert/strict";
import { test } from "node:test";
import { toUsageReport, UsageMonitor } from "../src/server/usage.ts";
import { windowPace, type UsageWindow } from "../src/shared/usage.ts";
import { eventually } from "./helpers.ts";

/** An answer as Claude Code gives it (trimmed), with the server's rows in `limits` */
const answer = {
  subscription_type: "team",
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 31, resets_at: "2026-11-30T20:30:00.277090+00:00" },
    seven_day: { utilization: 16, resets_at: "2026-12-06T03:00:00.277106+00:00" },
    seven_day_opus: null,
    some_future_field: { whatever: true },
    extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1234, utilization: 24, currency: "USD" },
    limits: [
      { kind: "session", group: "session", percent: 31, resets_at: "2026-11-30T20:30:00.277090+00:00", severity: "normal", is_active: true, scope: null },
      { kind: "weekly_all", group: "weekly", percent: 16, resets_at: "2026-12-06T03:00:00.277106+00:00", severity: "warning", is_active: false, scope: null },
      { kind: "weekly_scoped", group: "weekly", percent: 120, resets_at: null, severity: "bogus", scope: { model: { display_name: "Fable", id: null }, surface: null } },
      { kind: "weekly_scoped", group: "weekly", percent: "n/a" }
    ]
  }
};

test("The usage report follows the server's rows, with model-specific windows", () => {
  const report = toUsageReport(answer, new Date("2026-11-30T19:00:00Z"));
  assert.equal(report.available, true);
  assert.equal(report.subscription, "team");
  assert.equal(report.fetched, "2026-11-30T19:00:00.000Z");
  assert.deepEqual(report.windows, [
    { kind: "session", group: "session", label: "Session (5h)", percent: 31, resetsAt: "2026-11-30T20:30:00.277090+00:00", severity: "normal" },
    { kind: "weekly_all", group: "weekly", label: "Weekly (7d)", percent: 16, resetsAt: "2026-12-06T03:00:00.277106+00:00", severity: "warning" },
    //clamped, and graded from the percentage when the server's severity is unknown. A row without a number is skipped
    { kind: "weekly_scoped", group: "weekly", label: "Weekly · Fable", percent: 100, resetsAt: "", severity: "critical" }
  ]);
  assert.deepEqual(report.extraUsage, { usedCredits: 1234, monthlyLimit: 5000, currency: "USD" });
});

test("Without the server's rows, the named windows are used", () => {
  const { limits, ...fields } = answer.rate_limits;
  const report = toUsageReport({ ...answer, rate_limits: { ...fields, extra_usage: { is_enabled: false }, seven_day_sonnet: { utilization: 80, resets_at: "x" }, model_scoped: [{ display_name: "Fable", utilization: 92, resets_at: null }] } });
  assert.deepEqual(report.windows.map(w => [w.label, w.percent, w.severity]), [
    ["Session (5h)", 31, "normal"],
    ["Weekly (7d)", 16, "normal"],
    ["Weekly · Sonnet", 80, "warning"],
    ["Weekly · Fable", 92, "critical"]
  ]);
  assert.equal(report.extraUsage, null);
});

test("Without plan limits (an API key), or with an answer we don't understand, there is nothing to show", () => {
  assert.deepEqual(toUsageReport({ subscription_type: null, rate_limits_available: false, rate_limits: null }).windows, []);
  assert.equal(toUsageReport({ subscription_type: null, rate_limits_available: false, rate_limits: null }).available, false);
  assert.equal(toUsageReport("nonsense").available, false);
  assert.equal(toUsageReport(undefined).available, false);
});

test("The monitor fetches once at a time, keeps the last windows when fetching fails, and fetches again after a turn", async () => {
  let calls = 0;
  let fail = false;
  let release = () => { };
  const monitor = new UsageMonitor({
    fetch: async () => {
      ++calls;
      await new Promise<void>(resolve => release = resolve);
      if (fail)
        throw new Error("offline");
      return answer;
    },
    afterTurnMs: 10,
    minGapMs: 0
  });
  const pushed: unknown[] = [];
  monitor.on("changed", report => pushed.push(report));
  const current = () => monitor.current; //not narrowed to null by the assertion below
  assert.equal(current(), null);

  const first = monitor.refresh();
  const second = monitor.refresh();
  assert.equal(calls, 1, "a refresh while one runs waits for that one");
  release();
  assert.equal(await first, await second);
  assert.equal(current()?.windows.length, 3);
  assert.equal(pushed.length, 1);

  fail = true;
  const failing = monitor.refresh();
  release();
  const failed = await failing;
  assert.equal(failed.error, "offline");
  assert.equal(failed.windows.length, 3, "still shows what it had");
  assert.equal(failed.available, true);

  fail = false;
  monitor.turnEnded();
  await eventually(async () => assert.equal(calls, 3));
  release();
  await eventually(async () => assert.equal(current()?.error, ""));
  monitor.stop();
});

test("The API reports no usage without a monitor", async () => {
  const { createAPI } = await import("../src/server/api.ts");
  const api = createAPI({ conversations: {} as never, terminals: {} as never });
  assert.deepEqual(await api.getUsage(), {});
  assert.equal(await api.refreshUsage(), null);
});

test("The pace is how far into its window we are, for the windows whose length we know", () => {
  const window = (group: string, resetsAt: string): UsageWindow => ({ kind: group, group, label: group, percent: 10, resetsAt, severity: "normal" });
  const now = Date.parse("2026-12-03T11:40:00Z");
  //a session window from 09:20 until 14:20: 2h20m of 5h passed
  assert.equal(windowPace(window("session", "2026-12-03T14:20:00Z"), now)?.toFixed(2), (140 / 300 * 100).toFixed(2));
  //a weekly window from Sun Nov 29 04:00 until Sun Dec 6 04:00
  assert.equal(windowPace(window("weekly", "2026-12-06T04:00:00Z"), now)?.toFixed(2), ((4 * 24 + 7 + 40 / 60) / 168 * 100).toFixed(2));
  //unknown length, no reset time, or a reset time that doesn't fit the window
  assert.equal(windowPace(window("monthly", "2026-12-06T04:00:00Z"), now), null);
  assert.equal(windowPace(window("session", ""), now), null);
  assert.equal(windowPace(window("session", "2026-12-03T11:00:00Z"), now), null);
  assert.equal(windowPace(window("session", "2026-12-03T17:00:00Z"), now), null);
});
