/* Keeps the <details> in the chat's item HTML (a thinking block, a tool call's result, a message from another
   conversation) open once you opened them. That HTML is inserted by React (dangerouslySetInnerHTML): when an item's
   HTML changes, the item is drawn again (eg. it moved into a group of tool calls) or the streaming thinking grows,
   React puts in new elements, which would be closed again.

   A <details> is known by its item (data-key, or data-partial for the streaming text) and its index among the item's
   own <details>. The ones React draws itself (subagents, groups of tool calls) keep their state in ChatPane. When
   the streaming thinking was open, the thinking item that replaces it opens too */

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { ChatItem } from "../api.ts";

const itemSelector = "[data-key], [data-partial]";

function isOwnDetails(details: HTMLDetailsElement, item: Element) {
  return details.closest(itemSelector) === item
    && !details.classList.contains("chat__subagent")
    && !details.classList.contains("chat__toolgroup")
    && !details.closest(".fileview");
}

/** The item's own <details>, in document order */
function getOwnDetails(item: Element) {
  return [...item.querySelectorAll("details")].filter(details => isOwnDetails(details, item));
}

function getItemId(item: HTMLElement) {
  return item.dataset.key !== undefined ? `key:${item.dataset.key}` : `partial:${item.dataset.partial}`;
}

/** The id of a <details> in an item's HTML, or "" when it isn't one */
function getDetailsId(details: HTMLDetailsElement) {
  const item = details.closest<HTMLElement>(itemSelector);
  if (!item || !isOwnDetails(details, item))
    return "";
  return `${getItemId(item)}#${getOwnDetails(item).indexOf(details)}`;
}

function findItem(content: HTMLElement, itemId: string) {
  const [kind, value] = [itemId.slice(0, itemId.indexOf(":")), itemId.slice(itemId.indexOf(":") + 1)];
  return content.querySelector<HTMLElement>(kind === "key" ? `[data-key="${CSS.escape(value)}"]` : `[data-partial="${CSS.escape(value)}"]`);
}

const partialThinking = "partial:thinking#";

/** Call in ChatPane, after its other hooks that change the DOM. `resetKey` changes with the conversation */
export function useKeepDetailsOpen(content: RefObject<HTMLElement | null>, resetKey: string, items: readonly ChatItem[]) {
  const opened = useRef(new Set<string>());
  /** The keys of the items seen so far (null before the first ones), to know which thinking item is new */
  const knownKeys = useRef<ReadonlySet<string> | null>(null);
  /** The streaming thinking was open when it went away: open the thinking item that is added for it */
  const carry = useRef(false);

  useLayoutEffect(() => {
    opened.current = new Set;
    knownKeys.current = null;
    carry.current = false;
  }, [resetKey]);

  useEffect(() => {
    const node = content.current;
    if (!node)
      return;
    //toggle doesn't bubble, so listen while it's captured
    function onToggle(event: Event) {
      if (!(event.target instanceof HTMLDetailsElement) || !event.target.isConnected)
        return;
      const id = getDetailsId(event.target);
      if (!id)
        return;
      if (event.target.open)
        opened.current.add(id);
      else
        opened.current.delete(id);
    }
    node.addEventListener("toggle", onToggle, true);
    return () => node.removeEventListener("toggle", onToggle, true);
  }, [content]);

  //The thinking that streamed in open: open the thinking item that is added for it
  useLayoutEffect(() => {
    if (!items.length)
      return;
    const known = knownKeys.current;
    knownKeys.current = new Set(items.map(item => item.key));
    if (!known)
      return;
    const added = items.find(item => item.role === "thinking" && !known.has(item.key));
    if (!added)
      return;
    const partialIds = [...opened.current].filter(id => id.startsWith(partialThinking));
    if (partialIds.length || carry.current)
      opened.current.add(`key:${added.key}#0`);
    //The streaming thinking is handed over: the next one starts closed
    for (const id of partialIds)
      opened.current.delete(id);
    carry.current = false;
  }, [items]);

  //After every render: open what React drew closed again, and forget the streaming thinking once it's gone
  useLayoutEffect(() => {
    const node = content.current;
    if (!node)
      return;
    for (const id of [...opened.current]) {
      const split = id.lastIndexOf("#");
      const item = findItem(node, id.slice(0, split));
      if (!item) {
        //An item that isn't drawn (yet) keeps its state. The streaming thinking doesn't come back: its item will
        if (id.startsWith(partialThinking)) {
          opened.current.delete(id);
          carry.current = true;
        }
        continue;
      }
      const details = getOwnDetails(item)[Number(id.slice(split + 1))];
      if (details && !details.open)
        details.open = true;
    }
  });
}
