/* The usage meter left of the Send button: Claude's plan usage limits (see server/usage.ts and doc/usage.md). A
   compact pill with two micro-bars (the 5-hour session window on top, the weekly window below) and the highest
   percentage of all windows. Clicking it opens a popup with every window, when each resets, and the model-specific
   ones. A thin red line on each bar shows how much of the window has passed (the pace). Hidden when plan limits don't apply (eg. Claude Code uses an API key) or aren't known yet.
   With more than one Claude account it shows the usage of the account in use (see doc/usage.md), with its title.
   AccountUsageSummary shows an account's session and weekly usage in the settings and the workspace dialog */

import { useEffect, useRef, useState } from "react";
import { windowPace, type UsageReport, type UsageSeverity, type UsageWindow } from "../../shared/usage.ts";
import { refreshUsage, useUsage } from "../usage.ts";
import { useSettings } from "../settings.ts";
import { defaultAccountTitle } from "../../shared/settings.ts";

const severityRank: Record<UsageSeverity, number> = { normal: 0, warning: 1, critical: 2 };

/** The popup warns from this percentage on */
const warnPercent = 85;

function worst(windows: UsageWindow[]): UsageSeverity {
  return windows.reduce<UsageSeverity>((acc, w) => severityRank[w.severity] > severityRank[acc] ? w.severity : acc, "normal");
}

/** "Resets in 2h 14m" within a day, else "Resets Thu 14:00" */
function formatReset(iso: string, now: number) {
  const at = Date.parse(iso);
  if (!iso || Number.isNaN(at))
    return "";
  const minutes = Math.max(Math.round((at - now) / 60_000), 0);
  if (minutes < 24 * 60)
    return `Resets in ${minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`}`;
  return `Resets ${new Date(at).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}`;
}

function formatExact(iso: string) {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" }) : "";
}

function formatAgo(iso: string, now: number) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}

/** A usage bar, with a red line where the usage would be if it were spread evenly over the window, when we can tell */
function Bar({ window, large, now }: { window: UsageWindow | undefined; large?: boolean; now: number }) {
  const percent = window?.percent ?? 0;
  const pace = window ? windowPace(window, now) : null;
  return (
    <span className={`usage__bar ${large ? "usage__bar--large" : ""}`}>
      <span className={`usage__track ${large ? "usage__track--large" : ""}`}>
        <span className={`usage__fill usage__fill--${window?.severity ?? "normal"} ${percent >= 98 ? "usage__fill--pulse" : ""}`} style={{ width: `${percent}%` }} />
      </span>
      {pace !== null && <span className="usage__pace" style={{ left: `${pace}%` }} title={`${Math.round(pace)}% of the window has passed`} />}
    </span>
  );
}

function formatMoney(minorUnits: number | null, currency: string) {
  if (minorUnits === null)
    return "?";
  try {
    return (minorUnits / 100).toLocaleString(undefined, { style: "currency", currency: currency || "USD" });
  } catch {
    return `${(minorUnits / 100).toFixed(2)} ${currency}`;
  }
}

/** An account's session and weekly usage in a line: two small bars, and their percentages. Nothing while it isn't known
    or plan limits don't apply */
export function AccountUsageSummary({ usage }: { usage: UsageReport | null }) {
  const now = Date.now();
  if (!usage?.available || !usage.windows.length)
    return null;
  const session = usage.windows.find(w => w.kind === "session");
  const weekly = usage.windows.find(w => w.kind === "weekly_all");
  const percent = (w: UsageWindow | undefined) => <b className={`usage__percent--${w?.severity ?? "normal"}`}>{w ? `${Math.round(w.percent)}%` : "?"}</b>;
  return (
    <span className="accountusage" title={usage.windows.map(w => `${w.label}: ${Math.round(w.percent)}%`).join("\n")}>
      <span className="usage__bars">
        <Bar window={session} now={now} />
        <Bar window={weekly} now={now} />
      </span>
      {/* spaces between the parts: a select without customizable options shows only the text */}
      <span className="accountusage__text"> Session {percent(session)} · Weekly {percent(weekly)}</span>
    </span>
  );
}

/** The title of an account by its id, and its folder ("" for the default account), for the meter. Both "" when
    there are no other accounts than the default one */
function useAccountTitle(account: string): { title: string; folder: string } {
  const settings = useSettings();
  if (!settings.accounts.length)
    return { title: "", folder: "" };
  const found = settings.accounts.find(a => a.id === account);
  return account ? { title: found?.title ?? "", folder: found?.configDir ?? "" } : { title: defaultAccountTitle, folder: "" };
}

function UsagePopup({ usage, account, title, folder, now }: { usage: UsageReport; account: string; title: string; folder: string; now: number }) {
  const [refreshing, setRefreshing] = useState(false);
  const groups = [...new Set(usage.windows.map(w => w.group))];
  const nearLimit = usage.windows.filter(w => w.percent >= warnPercent);
  const hasPace = usage.windows.some(w => windowPace(w, now) !== null);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await refreshUsage(account);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="usage__popup" role="dialog" aria-label="Claude usage limits">
      <div className="usage__head">
        <strong>Claude usage limits</strong>
        {usage.subscription && <span className="usage__plan">{usage.subscription}</span>}
      </div>
      {title && <div className="usage__account">{title}{folder && ` · ${folder}`}</div>}
      {groups.map(group => (
        <div key={group} className="usage__group">
          {usage.windows.filter(w => w.group === group).map((w, idx) => (
            <div key={`${w.kind}-${w.label}-${idx}`} className="usage__row">
              <div className="usage__rowhead">
                <span className="usage__label">{w.label}</span>
                <span className={`usage__percent usage__percent--${w.severity}`}>{Math.round(w.percent)}%</span>
              </div>
              <Bar window={w} large now={now} />
              {w.resetsAt && <div className="usage__reset" title={formatExact(w.resetsAt)}>{formatReset(w.resetsAt, now)} · {formatExact(w.resetsAt)}</div>}
            </div>
          ))}
        </div>
      ))}
      {usage.extraUsage && (
        <div className="usage__extra">
          Extra usage: {formatMoney(usage.extraUsage.usedCredits, usage.extraUsage.currency)}
          {usage.extraUsage.monthlyLimit !== null && ` of ${formatMoney(usage.extraUsage.monthlyLimit, usage.extraUsage.currency)} this month`}
        </div>
      )}
      {nearLimit.length > 0 && (
        <div className="usage__warning">
          {nearLimit.map(w => w.label).join(", ")} {nearLimit.length > 1 ? "are" : "is"} close to the limit. Claude stops when a window is used up, until it resets.
        </div>
      )}
      {hasPace && (
        <div className="usage__legend">
          <span className="usage__legendmark" aria-hidden="true" />
          <span>The line shows how much of the window has passed. If the bar runs past it, you're using more than an even pace would.</span>
        </div>
      )}
      {usage.error && <div className="usage__error">Couldn't update: {usage.error}</div>}
      <div className="usage__foot">
        <span className="hint">Updated {formatAgo(usage.fetched, now)}</span>
        <button type="button" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? "Refreshing…" : "Refresh"}</button>
      </div>
    </div>
  );
}

/** `account`: the id of the account in use ("" for the default account). null: none of the accounts (a conversation
    whose account was removed): nothing is shown */
export function UsageMeter({ account }: { account: string | null }) {
  const usage = useUsage(account ?? "");
  const { title, folder } = useAccountTitle(account ?? "");
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  //The reset countdowns
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  //Clicking elsewhere closes the popup
  useEffect(() => {
    if (!open)
      return;
    const onDown = (e: MouseEvent) => {
      if (!container.current?.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  if (account === null || !usage?.available || !usage.windows.length)
    return null;

  const session = usage.windows.find(w => w.kind === "session");
  const weekly = usage.windows.find(w => w.kind === "weekly_all");
  const highest = usage.windows.reduce((max, w) => w.percent > max.percent ? w : max);
  const severity = worst(usage.windows);
  const summary = usage.windows.map(w => `${w.label}: ${Math.round(w.percent)}%`).join("\n");

  return (
    <div className="usage" ref={container} onKeyDown={e => {
      if (e.key === "Escape" && open) { //closes the popup, and goes back to the meter
        e.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <button type="button" ref={trigger} className="usage__pill" aria-haspopup="dialog" aria-expanded={open}
        title={`Claude usage limits${title ? ` of ${title}` : ""}\n${summary}`} aria-label={`Claude usage${title ? ` of ${title}` : ""}: ${summary.replace(/\n/g, ", ")}`}
        onClick={() => {
          setNow(Date.now());
          setOpen(!open);
        }}>
        {title && <span className="usage__accounttitle">{title}</span>}
        <span className={`usage__dot usage__fill--${severity}`} />
        <span className="usage__bars">
          <Bar window={session} now={now} />
          <Bar window={weekly} now={now} />
        </span>
        <span className={`usage__value usage__percent--${highest.severity}`}>{Math.round(highest.percent)}%</span>
      </button>
      {open && <UsagePopup usage={usage} account={account} title={title} folder={folder} now={now} />}
    </div>
  );
}
