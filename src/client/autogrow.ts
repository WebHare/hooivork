/* Text areas that grow with what you type: from their `rows` up to 30% of the height of the pane they are in (or of
   the window), after which they scroll. Used for the message box and the box that adds a todo item */

import { useEffect, useLayoutEffect, type RefObject } from "react";

/** The share of the pane's height a text area grows to at most */
const maxShare = 0.3;

function fit(textarea: HTMLTextAreaElement) {
  const available = textarea.closest(".pane")?.clientHeight || window.innerHeight;
  textarea.style.height = ""; //back to its rows, to measure what the text needs
  const minHeight = textarea.offsetHeight;
  const borders = textarea.offsetHeight - textarea.clientHeight;
  const needed = textarea.scrollHeight + borders;
  const height = Math.min(needed, Math.max(available * maxShare, minHeight));
  if (height > minHeight)
    textarea.style.height = `${height}px`;
  textarea.style.overflowY = needed > height ? "auto" : "hidden";
}

/** Make the text area grow with `value` (its text), and fit it again when its pane (or the window) is resized */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  useLayoutEffect(() => {
    if (ref.current)
      fit(ref.current);
  }, [ref, value]);

  useEffect(() => {
    const textarea = ref.current;
    if (!textarea)
      return;
    const observer = new ResizeObserver(() => fit(textarea));
    observer.observe(textarea.closest(".pane") ?? document.documentElement);
    return () => observer.disconnect();
  }, [ref]);
}
