/* Drawing a chat bottom up (components/ChatPane.tsx): when it opens, only the entries at the bottom that fill the
   visible area and one screen more are drawn, and earlier ones are added, a batch at a time, as you scroll up to
   within a screen of the top. Entries that were drawn stay drawn. Adding entries above keeps what you look at in
   place. A link to an earlier entry draws down to it, and ⌘F (Ctrl+F) draws everything first, so the browser's
   find-in-page finds it. See "Showing it" in doc/conversations.md */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

/** How many entries are added at a time */
export const batchSize = 20;

/** The first entry to draw when a chat with `count` entries opens */
export function getInitialFirst(count: number): number {
  return Math.max(0, count - batchSize);
}

/** The first entry to draw to add a batch above `first` */
export function getEarlierFirst(first: number): number {
  return Math.max(0, first - batchSize);
}

/** The first entry to draw so that entry `index` is drawn too: whole batches above `first` */
export function getFirstIncluding(first: number, index: number): number {
  return index >= first ? first : Math.max(0, first - Math.ceil((first - index) / batchSize) * batchSize);
}

/** `first` for a chat that has `count` entries now: if it got shorter (eg. a different set of sessions), at least the
    last batch is drawn */
export function clampFirst(first: number, count: number): number {
  return Math.min(first, getInitialFirst(count));
}

/** Whether a batch more must be drawn above: there are earlier entries, and less than a screen is drawn above the
    visible area (the part above it when the chat is scrolled to the bottom, if it sticks there) */
export function needsEarlier(first: number, metrics: { scrollTop: number; scrollHeight: number; clientHeight: number }, sticksToBottom: boolean): boolean {
  const above = sticksToBottom ? metrics.scrollHeight - metrics.clientHeight : metrics.scrollTop;
  return first > 0 && above < metrics.clientHeight;
}

/** Where something you look at is, to put it back there after entries were added above it */
interface ScrollAnchor {
  element: Element;
  top: number;
}

/** The first child of `content` that is (partly) in view in `scroller`, and its position */
function findScrollAnchor(scroller: HTMLElement, content: HTMLElement): ScrollAnchor | null {
  const viewTop = scroller.getBoundingClientRect().top;
  for (const element of content.children) {
    const rect = element.getBoundingClientRect();
    if (rect.bottom > viewTop)
      return { element, top: rect.top };
  }
  return null;
}

/** Which entries of a chat to draw: from `first` on. `count` is the number of entries, `ready` whether they're the
    ones of conversation `resetKey` (fetched). `onScroll` must be called from the scroller's scroll event */
export function useBottomUp({ count, ready, resetKey, scroller, content, sticksToBottom }: {
  count: number;
  ready: boolean;
  resetKey: string;
  scroller: RefObject<HTMLElement | null>;
  content: RefObject<HTMLElement | null>;
  /** Whether the chat sticks to the bottom (then it is scrolled there after entries were added) */
  sticksToBottom: () => boolean;
}) {
  const [shown, setShown] = useState<{ key: string; first: number } | null>(null);
  const current = ready && shown?.key === resetKey ? shown : null;
  const first = current ? clampFirst(current.first, count) : getInitialFirst(count);
  /** What to put back in place after the next change of `first`, if anything */
  const anchor = useRef<ScrollAnchor | null>(null);
  const latest = useRef({ first, resetKey, sticksToBottom });
  latest.current = { first, resetKey, sticksToBottom };

  //Start at the bottom once the entries of this conversation are there
  useLayoutEffect(() => {
    if (ready && shown?.key !== resetKey)
      setShown({ key: resetKey, first: getInitialFirst(count) });
  }, [ready, shown, resetKey, count]);

  /** Draw from entry `next` on. `keepPosition`: keep what you look at in place */
  const showFrom = useCallback((next: number, keepPosition: boolean) => {
    const { first, resetKey } = latest.current;
    if (next >= first)
      return;
    anchor.current = keepPosition && scroller.current && content.current ? findScrollAnchor(scroller.current, content.current) : null;
    setShown({ key: resetKey, first: next });
  }, [scroller, content]);

  /** Add a batch above, if less than a screen is drawn above what you see */
  const checkEarlier = useCallback(() => {
    const node = scroller.current;
    const { first, sticksToBottom } = latest.current;
    if (node && needsEarlier(first, node, sticksToBottom()))
      showFrom(getEarlierFirst(first), true);
  }, [scroller, showFrom]);

  //After entries were added above: put what you looked at back in place (or stay at the bottom), and fill up to a
  //screen above it
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !current)
      return;
    if (latest.current.sticksToBottom())
      node.scrollTop = node.scrollHeight;
    else if (anchor.current?.element.isConnected)
      node.scrollTop += anchor.current.element.getBoundingClientRect().top - anchor.current.top;
    anchor.current = null;
    checkEarlier();
  }, [first, count, current, scroller, checkEarlier]);

  //⌘F (Ctrl+F): draw everything before the browser's find bar opens, so it finds all of it
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === "f" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && latest.current.first > 0)
        flushSync(() => showFrom(0, true));
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [showFrom]);

  return {
    /** The first entry to draw */
    first,
    /** Call on the scroller's scroll event */
    onScroll: checkEarlier,
    /** Draw down to entry `index` (eg. for a link to it), without keeping the position: it is scrolled to */
    showIndex: useCallback((index: number) => showFrom(getFirstIncluding(latest.current.first, index), false), [showFrom])
  };
}
