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

  //Show it the moment the cache expires (and update "… ago" now and then while it's shown)
  useEffect(() => {
    if (!stats)
      return;
    setNow(Date.now());
    const wait = expires - Date.now();
    const timer = wait > 0 ? setTimeout(() => setNow(Date.now()), wait + 50) : setInterval(() => setNow(Date.now()), 30_000);
    return () => wait > 0 ? clearTimeout(timer) : clearInterval(timer);
  }, [stats, expires, now > expires]); //once expired, it restarts as an interval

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
