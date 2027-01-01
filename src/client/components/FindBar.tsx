/* The find bar above the chat: searches the conversation as you type, shows the number of hits and steps through them.
   Shown by ChatPane, which draws the whole chat while it is there. The searching itself is in chat/find.ts, the
   requirements under "Find in the conversation" in doc/conversations.md */

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChatText, getFolded, getHitRect, getRange, getStartHit, sampleIndexes, scrollToHit, type Hit } from "../chat/find.ts";

/** Painting more hits than this (eg. for a single letter) is slow: then only the ones around the current hit are */
const maxPainted = 2000;
/** More marks next to the scrollbar than this can't be told apart */
const maxTicks = 500;

/** What you searched for last, to start with when the bar opens again */
let lastQuery = "";

interface FindState {
  /** The index of the current hit, -1 without hits */
  current: number;
  total: number;
  /** The hits in tool calls, whether they're included or not */
  inTools: number;
}

function paint(hits: readonly Hit[], current: number) {
  if (!("highlights" in CSS)) //an older browser: stepping through the hits still works
    return;
  const from = Math.max(0, Math.min(current - maxPainted / 2, hits.length - maxPainted));
  CSS.highlights.set("find-hit", new Highlight(...hits.slice(from, from + maxPainted).filter(hit => hit !== hits[current]).map(getRange)));
  CSS.highlights.set("find-current", new Highlight(...hits[current] ? [getRange(hits[current])] : []));
}

/** `content` is the chat, in `scroller`; `ticks` the strip next to its scrollbar for the marks. It searches once the
    chat is `ready`: all of it is drawn. Increase `focusRequest` to put the focus in the field */
export function FindBar({ content, scroller, ticks, ready, focusRequest, onClose }: {
  content: RefObject<HTMLElement | null>;
  scroller: RefObject<HTMLElement | null>;
  ticks: RefObject<HTMLElement | null>;
  ready: boolean;
  focusRequest: number;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(lastQuery);
  const [matchCase, setMatchCase] = useState(false);
  const [withTools, setWithTools] = useState(false);
  const [state, setState] = useState<FindState>({ current: -1, total: 0, inTools: 0 });
  const text = useRef<ChatText | null>(null);
  const hits = useRef<Hit[]>([]);
  const current = useRef(-1);
  /** The <details> that were opened to show the current hit */
  const opened = useRef<HTMLDetailsElement[]>([]);
  /** Where in the chat the search starts (see getStartHit): the bottom of what you saw, or the hit you stepped to. Not
      where the hits for the text so far made it scroll to, or it would move up with each letter. null after you scrolled.
      Kept as a place in a child of the chat: an image that loads above it moves it along */
  const origin = useRef<{ element: Element; offset: number } | null>(null);

  function setOrigin(y: number) {
    const element = [...content.current!.children].findLast(child => child.getBoundingClientRect().top <= y);
    origin.current = element ? { element, offset: y - element.getBoundingClientRect().top } : null;
  }

  /** Where the search starts, on the screen */
  function getOrigin() {
    if (!origin.current?.element.isConnected)
      setOrigin(scroller.current!.getBoundingClientRect().bottom);
    return origin.current ? origin.current.element.getBoundingClientRect().top + origin.current.offset : 0;
  }

  function search() {
    const all = text.current!.find(query, matchCase);
    hits.current = withTools ? all : all.filter(hit => !hit.block.inTool);
    return all.filter(hit => hit.block.inTool).length;
  }

  /** The marks next to the scrollbar, and the number of hits on what is folded */
  function showPlaces() {
    const node = scroller.current, strip = ticks.current;
    if (!node || !strip || !content.current)
      return;
    const folded = new Map<Element, number>;
    for (const hit of hits.current) {
      const summary = getFolded(hit)[0]?.querySelector(":scope > summary");
      if (summary)
        folded.set(summary, (folded.get(summary) ?? 0) + 1);
    }
    for (const summary of content.current.querySelectorAll("summary[data-hits]"))
      if (!folded.has(summary))
        summary.removeAttribute("data-hits");
    for (const [summary, count] of folded)
      summary.setAttribute("data-hits", count === 1 ? "1 hit" : `${count} hits`);

    const indexes = sampleIndexes(hits.current.length, maxTicks);
    if (current.current >= 0 && !indexes.includes(current.current))
      indexes.push(current.current);
    //Measure them all before changing anything
    const chatTop = node.getBoundingClientRect().top - node.scrollTop;
    const places = indexes.map(index => ({ isCurrent: index === current.current, top: (getHitRect(hits.current[index]).top - chatTop) / node.scrollHeight * 100 }));
    strip.replaceChildren(...places.map(({ isCurrent, top }) => {
      const tick = document.createElement("div");
      tick.className = isCurrent ? "find__tick find__tick--current" : "find__tick";
      tick.style.top = `${top}%`;
      return tick;
    }));
  }

  /** Open what the current hit is folded in, fold what was opened for the previous one, and scroll to it */
  function reveal() {
    const hit = hits.current[current.current];
    opened.current = opened.current.filter(details => {
      if (hit && details.contains(hit.block.nodes[0]))
        return details.open;
      if (details.open) {
        details.open = false;
        //The browser sends this later. ChatPane and useKeepDetailsOpen must know now, or they open it again when
        //the chat is drawn in between
        details.dispatchEvent(new Event("toggle"));
      }
      return false;
    });
    if (!hit)
      return;
    for (const details of getFolded(hit)) {
      details.open = true;
      opened.current.push(details);
    }
    scrollToHit(hit, scroller.current!);
  }

  function show(inTools?: number) {
    paint(hits.current, current.current);
    showPlaces();
    setState(previous => ({ current: current.current, total: hits.current.length, inTools: inTools ?? previous.inTools }));
  }

  function step(by: number) {
    const count = hits.current.length;
    if (!count)
      return;
    current.current = (current.current + by + count) % count;
    reveal();
    setOrigin(getHitRect(hits.current[current.current]).bottom);
    show();
  }

  /** The chat changed (eg. Claude writes): find the hits again, without going anywhere */
  function refresh() {
    if (!ready)
      return;
    const inTools = search();
    current.current = Math.min(Math.max(current.current, 0), hits.current.length - 1);
    show(inTools);
  }

  const latest = useRef({ refresh, showPlaces });
  latest.current = { refresh, showPlaces };

  useLayoutEffect(() => {
    const chat = content.current!, view = scroller.current!, strip = ticks.current;
    text.current = new ChatText(chat, () => latest.current.refresh());
    const showPlaces = () => latest.current.showPlaces();
    const onUserScroll = () => {
      origin.current = null;
    };
    const resized = new ResizeObserver(showPlaces);
    resized.observe(view);
    resized.observe(chat); //also when something is folded or opened
    for (const type of ["wheel", "touchmove", "pointerdown"])
      view.addEventListener(type, onUserScroll, { passive: true });
    return () => {
      text.current?.dispose();
      resized.disconnect();
      for (const type of ["wheel", "touchmove", "pointerdown"])
        view.removeEventListener(type, onUserScroll);
      if ("highlights" in CSS) {
        CSS.highlights.delete("find-hit");
        CSS.highlights.delete("find-current");
      }
      for (const summary of chat.querySelectorAll("summary[data-hits]"))
        summary.removeAttribute("data-hits");
      strip?.replaceChildren();
    };
  }, [content, scroller, ticks]);

  //Search as you type
  useLayoutEffect(() => {
    lastQuery = query;
    if (!ready)
      return;
    const from = getOrigin();
    const inTools = search();
    current.current = getStartHit(hits.current.length, index => getHitRect(hits.current[index]).bottom, from);
    reveal();
    show(inTools);
  }, [ready, query, matchCase, withTools]);

  //Into the field when the bar opens (or ⌘F is pressed again), and back to where you were when it closes
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusRequest]);
  const bar = useRef<HTMLDivElement>(null);
  const [before] = useState(() => document.activeElement);
  function close() {
    onClose();
    if (bar.current?.contains(document.activeElement) && before instanceof HTMLElement && before.isConnected)
      before.focus({ preventScroll: true });
  }

  //Esc closes it, also from the chat. Elsewhere (eg. in the message box) Esc has its own meaning
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as Node | null;
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing)
        return;
      if (target !== document.body && !bar.current?.contains(target) && !scroller.current?.contains(target))
        return;
      event.preventDefault();
      closeRef.current();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [scroller]);

  const { total, inTools } = state;
  return (
    <div className="find" role="search" ref={bar}>
      <div className="find__field">
        <input ref={input} value={query} placeholder="Find in this conversation" aria-label="Find in this conversation" spellCheck={false} autoComplete="off" autoCapitalize="off"
          enterKeyHint="search" onChange={e => setQuery(e.target.value)} onKeyDown={e => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing)
              return;
            e.preventDefault();
            step(e.shiftKey ? 1 : -1);
          }} />
        <span className={`find__count${query && !total ? " find__count--none" : ""}`} role="status">{!query ? "" : total ? `${state.current + 1} of ${total}` : "No hits"}</span>
        <button className="find__case" aria-pressed={matchCase} aria-label="Match case" title="Match case" onClick={() => setMatchCase(!matchCase)}>Aa</button>
      </div>
      <button className="find__step" disabled={!total} title="Earlier hit (Enter)" aria-label="Earlier hit" onClick={() => step(-1)}>↑</button>
      <button className="find__step" disabled={!total} title="Later hit (⇧Enter)" aria-label="Later hit" onClick={() => step(1)}>↓</button>
      {inTools > 0 && <button className="find__tools" aria-pressed={withTools} title={withTools ? "Leave out the hits in tool calls" : "Also go through the hits in tool calls and their results"}
        onClick={() => setWithTools(!withTools)}>{withTools ? "" : "+"}{inTools} in tool calls</button>}
      <button className="find__close" title="Close (Esc)" aria-label="Close" onClick={close}>×</button>
    </div>
  );
}
