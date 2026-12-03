/* The overlay that covers the message box of a Claude conversation whose prompt cache expired, so you don't send it a
   message by accident: that would write the whole context to the cache again (see "Context and prompt cache" in
   doc/conversations.md). You dismiss it to type after all. It covers only the message box, not the footer below it */

import { useEffect, useState, type RefObject } from "react";
import type { ContextStats } from "../api.ts";
import { formatDuration, formatTokens } from "./ContextMeter.tsx";

/** The expiries that were dismissed, as "<conversation id>|<cacheExpires>": once per expiry, so it comes back after
    the next response expires the cache again, and switching conversations doesn't bring it back */
const dismissed = new Set<string>();

/** Whether the overlay covers the message box now, and how to dismiss it. `context` is the selected Claude
    conversation's (null for none, or before its first response) */
export function useCacheExpiredOverlay(convId: string, context: { stats: ContextStats | null; running: boolean } | null) {
  const stats = context?.stats;
  const key = stats ? `${convId}|${stats.cacheExpires}` : "";
  const expires = stats ? Date.parse(stats.cacheExpires) : NaN;
  const [now, setNow] = useState(Date.now);
  const [, setDismissals] = useState(0); //rerenders after a dismissal

  //Show it the moment the cache expires (and update "… ago" now and then while it's shown)
  useEffect(() => {
    if (!stats)
      return;
    setNow(Date.now());
    const wait = expires - Date.now();
    const timer = wait > 0 ? setTimeout(() => setNow(Date.now()), wait + 50) : setInterval(() => setNow(Date.now()), 30_000);
    return () => wait > 0 ? clearTimeout(timer) : clearInterval(timer);
  }, [stats, expires, now > expires]); //once expired, it restarts as an interval

  const covered = Boolean(stats) && !context?.running && expires <= now && !dismissed.has(key);
  return {
    covered,
    expiredMs: now - expires,
    contextTokens: stats?.contextTokens ?? 0,
    dismiss: () => {
      dismissed.add(key);
      setDismissals(n => n + 1);
    }
  };
}

export function CacheExpiredOverlay({ expiredMs, contextTokens, buttonRef, onDismiss }: {
  expiredMs: number;
  contextTokens: number;
  /** The button that dismisses it, to put the focus on instead of the covered message box */
  buttonRef: RefObject<HTMLButtonElement | null>;
  onDismiss: () => void;
}) {
  return (
    <div className="cache-expired" role="alert">
      <div className="cache-expired__text">
        <strong>The prompt cache expired {formatDuration(expiredMs)} ago.</strong>
        {" "}Your next message writes all {formatTokens(contextTokens)} tokens of this conversation to the cache again:
        slower, and it costs more. Maybe start a new conversation instead?
      </div>
      <button type="button" ref={buttonRef} onClick={onDismiss}>Write a message anyway</button>
    </div>
  );
}
