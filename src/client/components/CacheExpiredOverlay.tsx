/* The overlay that covers the message box of a Claude conversation whose prompt cache expired, so you don't send it a
   message by accident: that would write the whole context to the cache again (see "Context and prompt cache" in
   doc/conversations.md). You dismiss it to type after all, go on from a summary (/resume-after-summary), or archive
   the conversation. It covers only the message
   box, not the footer below it */

import { useEffect, useState, type RefObject } from "react";
import type { ContextStats } from "../api.ts";
import { formatDuration, formatTokens } from "./ContextMeter.tsx";

/** Whether the overlay covers the message box now, and how to dismiss it. `context` is the selected Claude
    conversation's (null for none, or before its first response) */
export function useCacheExpiredOverlay(convId: string, context: { stats: ContextStats | null; running: boolean } | null) {
  const stats = context?.stats;
  const key = stats ? `${convId}|${stats.cacheExpires}` : "";
  const expires = stats ? Date.parse(stats.cacheExpires) : NaN;
  const [now, setNow] = useState(Date.now);
  /** The expiry that was dismissed, as "<conversation id>|<cacheExpires>": it comes back after the next response
      expires the cache again, and when you come back to the conversation after selecting another one */
  const [dismissed, setDismissed] = useState("");
  useEffect(() => setDismissed(""), [convId]);

  /* Show it the moment the cache expires (and update "… ago" now and then while it's shown). Not with one timeout
     until the expiry: timers don't run while the computer sleeps (and browsers delay them in background tabs), so
     after waking up such a timeout would only fire as late as the sleep lasted. So while the cache is warm, check the
     clock every few seconds and when the page becomes visible or focused again, and only re-render once it expired */
  useEffect(() => {
    if (!stats)
      return;
    setNow(Date.now());
    const expired = Date.now() >= expires;
    const check = () => {
      if (expired || Date.now() >= expires)
        setNow(Date.now());
    };
    const timer = setInterval(check, expired ? 30_000 : Math.min(Math.max(expires - Date.now() + 50, 50), 5_000));
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
    };
  }, [stats, expires, now >= expires]); //once expired, it restarts with the slower interval

  const covered = Boolean(stats) && !context?.running && expires <= now && dismissed !== key;
  return {
    covered,
    expiredMs: now - expires,
    contextTokens: stats?.contextTokens ?? 0,
    dismiss: () => setDismissed(key)
  };
}

export function CacheExpiredOverlay({ expiredMs, contextTokens, buttonRef, onDismiss, onResumeAfterSummary, onArchive }: {
  expiredMs: number;
  contextTokens: number;
  /** The button that dismisses it, to put the focus on instead of the covered message box */
  buttonRef: RefObject<HTMLButtonElement | null>;
  onDismiss: () => void;
  /** Go on in a new Claude session that starts from a summary of this one (/resume-after-summary) */
  onResumeAfterSummary: () => void;
  /** Archive the conversation, null if it can't be archived */
  onArchive: (() => void) | null;
}) {
  return (
    <div className="cache-expired" role="alert">
      <div className="cache-expired__text">
        <strong>The prompt cache expired {formatDuration(expiredMs)} ago.</strong>
        {" "}Your next message writes all {formatTokens(contextTokens)} tokens of this conversation to the cache again:
        slower, and it costs more. Maybe resume after a summary, or start a new conversation instead?
      </div>
      <div className="cache-expired__buttons">
        <button type="button" ref={buttonRef} onClick={onDismiss}>Write a message anyway</button>
        <button type="button" title="Go on in a new Claude session that starts from a summary of this one (/resume-after-summary)" onClick={onResumeAfterSummary}>Resume after a summary</button>
        {onArchive && <button type="button" onClick={onArchive}>Archive</button>}
      </div>
    </div>
  );
}
