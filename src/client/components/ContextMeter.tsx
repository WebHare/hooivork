/* The context meter left of the usage meter: how full the selected conversation's context is, and how long until its
   prompt cache expires (see server/contextstats.ts and "Context and prompt cache" in doc/conversations.md). A pill
   with a micro-bar for the context and a countdown, which goes from green through yellow to red as the cache gets
   close to expiring, and stays red with how long ago it expired. Clicking it opens a popup with the token counts */

import { useEffect, useRef, useState } from "react";
import type { ContextStats } from "../api.ts";

/** The context bar warns from this percentage on (Claude Code compacts the conversation when it's nearly full) */
const contextWarnPercent = 70;
const contextCriticalPercent = 85;

/** The color of the countdown: green with the whole lifetime left, yellow halfway, red when it's (nearly) expired */
export function cacheColor(remainingMs: number, ttlMs: number) {
  const left = Math.min(Math.max(remainingMs / ttlMs, 0), 1);
  return `hsl(${Math.round(left * 130)} 75% 38%)`;
}

/** "4:05" under an hour, "1:02:05" from an hour on */
export function formatCountdown(ms: number) {
  const seconds = Math.max(Math.floor(ms / 1000), 0);
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const shown = parts[0] ? parts : parts.slice(1);
  return shown.map((part, idx) => idx ? String(part).padStart(2, "0") : String(part)).join(":");
}

/** "12m", "3h 5m", "2d" */
export function formatDuration(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1)
    return `${Math.max(Math.floor(ms / 1000), 0)}s`;
  if (minutes < 60)
    return `${minutes}m`;
  if (minutes < 48 * 60)
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

/** 1234 → "1.2k", 1234567 → "1.23M" */
export function formatTokens(tokens: number) {
  if (tokens < 1000)
    return String(tokens);
  if (tokens < 1_000_000)
    return `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
  return `${(tokens / 1_000_000).toFixed(2)}M`;
}

function contextSeverity(percent: number) {
  return percent >= contextCriticalPercent ? "critical" : percent >= contextWarnPercent ? "warning" : "normal";
}

/** The state of the prompt cache at `now` */
function cacheState(context: ContextStats, running: boolean, now: number) {
  const ttlMs = context.cacheTtlSeconds * 1000;
  const remaining = Date.parse(context.cacheExpires) - now;
  if (running) //every response uses the cache again
    return { color: cacheColor(ttlMs, ttlMs), short: "active", long: "In use: the running turn keeps it warm", expired: false };
  if (remaining <= 0)
    return { color: cacheColor(0, ttlMs), short: `−${formatDuration(-remaining)}`, long: `Expired ${formatDuration(-remaining)} ago`, expired: true };
  return { color: cacheColor(remaining, ttlMs), short: formatCountdown(remaining), long: `Expires in ${formatCountdown(remaining)}`, expired: false };
}

function ContextPopup({ context, running, now }: { context: ContextStats; running: boolean; now: number }) {
  const percent = context.contextTokens / context.contextWindow * 100;
  const cache = cacheState(context, running, now);
  const { last, total } = context;
  const exact = (tokens: number) => tokens.toLocaleString();
  return (
    <div className="usage__popup context__popup" role="dialog" aria-label="Context and prompt cache">
      <div className="usage__group">
        <div className="usage__rowhead">
          <strong>Context</strong>
          <span className={`usage__percent usage__percent--${contextSeverity(percent)}`}>{Math.round(percent)}%</span>
        </div>
        <span className="usage__track usage__track--large">
          <span className={`usage__fill usage__fill--${contextSeverity(percent)}`} style={{ width: `${Math.min(percent, 100)}%` }} />
        </span>
        <div className="usage__reset">{exact(context.contextTokens)} of {exact(context.contextWindow)} tokens · {context.model}</div>
      </div>
      <div className="usage__group">
        <div className="usage__rowhead">
          <strong>Prompt cache</strong>
          <span className="usage__percent" style={{ color: cache.color }}>{cache.long}</span>
        </div>
        <div className="usage__reset">
          Lives {context.cacheTtlSeconds >= 3600 ? "1 hour" : `${context.cacheTtlSeconds / 60} minutes`} after its last use, the last response at {new Date(context.lastResponse).toLocaleTimeString()}
        </div>
        {cache.expired && <div className="usage__warning">Your next message writes all {formatTokens(context.contextTokens)} tokens to the cache again: slower, and it costs more than reading them from it.</div>}
      </div>
      <div className="usage__group">
        <strong>Tokens</strong>
        <dl className="context__table">
          <dt />
          <dd className="context__colhead">Last response</dd>
          <dd className="context__colhead">All {total.responses}</dd>
          {([
            ["Input", "input", "Input that wasn't read from or written to the cache"],
            ["Cache read", "cacheRead", "Input read from the prompt cache"],
            ["Cache write", "cacheWrite", "Input written to the prompt cache"],
            ["  of it 1 hour", "cacheWrite1h", "Written to the cache for an hour"],
            ["  of it 5 minutes", "cacheWrite5m", "Written to the cache for 5 minutes"],
            ["Output", "output", "Generated tokens, thinking included"]
          ] as const).map(([label, key, title]) => (
            <Row3 key={key} label={label} title={title} last={exact(last[key])} total={exact(total[key])} />
          ))}
        </dl>
      </div>
      <div className="hint">Counted from the transcript (since the last compaction), subagents not included</div>
    </div>
  );
}

function Row3({ label, title, last, total }: { label: string; title: string; last: string; total: string }) {
  return <><dt title={title}>{label}</dt><dd>{last}</dd><dd>{total}</dd></>;
}

/** `context`: null hides the meter (no conversation selected, or no response yet). `running`: a turn runs */
export function ContextMeter({ context, running }: { context: ContextStats | null; running: boolean }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  //The countdown: every second while the cache is warm, every 30 seconds after it expired
  const expired = context ? Date.parse(context.cacheExpires) <= now : true;
  useEffect(() => {
    if (!context)
      return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), expired ? 30_000 : 1000);
    return () => clearInterval(timer);
  }, [context, expired]);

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

  if (!context)
    return null;

  const percent = context.contextTokens / context.contextWindow * 100;
  const severity = contextSeverity(percent);
  const cache = cacheState(context, running, now);
  const summary = `Context: ${Math.round(percent)}% (${formatTokens(context.contextTokens)} of ${formatTokens(context.contextWindow)} tokens)\nPrompt cache: ${cache.long}`;

  return (
    <div className="usage context" ref={container} onKeyDown={e => {
      if (e.key === "Escape" && open) { //closes the popup, and goes back to the meter
        e.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <button type="button" ref={trigger} className="usage__pill" aria-haspopup="dialog" aria-expanded={open}
        title={summary} aria-label={summary.replace(/\n/g, ", ")} onClick={() => setOpen(!open)}>
        <span className="usage__bars">
          <span className="usage__track">
            <span className={`usage__fill usage__fill--${severity}`} style={{ width: `${Math.min(percent, 100)}%` }} />
          </span>
        </span>
        <span className={`usage__value usage__percent--${severity}`}>{Math.round(percent)}%</span>
        <span className="context__cache" style={{ color: cache.color }}>
          <span className="usage__dot" style={{ background: cache.color }} />
          {cache.short}
        </span>
      </button>
      {open && <ContextPopup context={context} running={running} now={now} />}
    </div>
  );
}
