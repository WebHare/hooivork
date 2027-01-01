/* Finding text in a chat (components/FindBar.tsx): the text that is drawn, in blocks, and the hits in it. The hits are
   ranges in the DOM, so the chat's HTML doesn't change for them. See "Find in the conversation" in
   doc/conversations.md */

/** Text that runs on, eg. a paragraph or a table cell: a hit can go through bold text or code, not from one block
    into the next */
interface Block {
  nodes: Text[];
  /** The text of the nodes, with every kind of white space as a space: each character stays at its position */
  text: string;
  /** In a tool call or a group of them */
  inTool: boolean;
}

export interface Hit {
  block: Block;
  start: number;
  end: number;
}

/** Lower case, with every character at the position it had: one whose lower case is longer (İ) is left as it is */
export function toLowerCaseInPlace(text: string): string {
  const lower = text.toLowerCase();
  return lower.length === text.length ? lower : text.replace(/[^]/g, c => c.toLowerCase().length === 1 ? c.toLowerCase() : c);
}

/** Every kind of white space (a line break in a paragraph, a non-breaking space) as a space */
export function normalizeSpaces(text: string): string {
  return text.replace(/\s/g, " ");
}

/** Where `query` starts in `text`. Hits don't overlap */
export function findPositions(text: string, query: string, matchCase: boolean): number[] {
  const needle = normalizeSpaces(matchCase ? query : toLowerCaseInPlace(query));
  const haystack = matchCase ? text : toLowerCaseInPlace(text);
  const positions: number[] = [];
  if (needle)
    for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length))
      positions.push(at);
  return positions;
}

/** In which of the consecutive texts with these lengths position `at` is, and where in it. The end of a hit (`isEnd`)
    belongs to the text it ends in, not to the next one */
export function locate(lengths: readonly number[], at: number, isEnd: boolean): { index: number; offset: number } {
  let index = 0;
  while (index < lengths.length - 1 && (isEnd ? at > lengths[index] : at >= lengths[index]))
    at -= lengths[index++];
  return { index, offset: at };
}

/** The hit to start at: the last of `count` hits that isn't below `bottom`, or else the first one; -1 without hits.
    `getBottom` gives where a hit ends, which (about) increases, so only a few of them are measured */
export function getStartHit(count: number, getBottom: (index: number) => number, bottom: number): number {
  let low = 0, high = count; //hits before low aren't below the bottom, those from high on are
  while (low < high) {
    const middle = (low + high) >> 1;
    if (getBottom(middle) <= bottom)
      low = middle + 1;
    else
      high = middle;
  }
  return count ? Math.max(0, low - 1) : -1;
}

/** At most `max` of the indexes 0..count-1, spread evenly */
export function sampleIndexes(count: number, max: number): number[] {
  return count <= max ? Array.from({ length: count }, (_, i) => i) : Array.from({ length: max }, (_, i) => Math.floor(i * count / max));
}

const blockSelector = "p, li, pre, td, th, summary, h1, h2, h3, h4, h5, h6, blockquote, div, details, dt, dd";
/** Not part of the conversation's text: controls, the inline file viewer, and the start of Claude's thinking that
    shows while the whole of it is folded */
const skipSelector = "button, select, textarea, script, style, .fileview, .chat-thinking__preview";

/** The text in one child of the chat's content. Only chat items count, not eg. the status line */
function readBlocks(root: Element): Block[] {
  const blocks: Block[] = [];
  if (!root.matches(".chat__item"))
    return blocks;
  let element: Element | null = null;
  let nodes: Text[] = [];
  const flush = () => {
    if (nodes.length)
      blocks.push({ nodes, text: normalizeSpaces(nodes.map(node => node.data).join("")), inTool: Boolean(element?.closest(".chat__item--tool, .chat__toolgroup")) });
    nodes = [];
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, node =>
    node instanceof Element && node.matches(skipSelector) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node instanceof Text) {
      const block = node.parentElement!.closest(blockSelector);
      if (block !== element)
        flush();
      element = block;
      nodes.push(node);
    } else if (node.nodeName === "BR") {
      flush();
    }
  }
  flush();
  return blocks;
}

/** The text of a chat, read once: only what changed is read again. `onChange` is called after the chat changed */
export class ChatText {
  readonly #content: HTMLElement;
  readonly #observer: MutationObserver;
  #blocks = new WeakMap<Element, Block[]>();

  constructor(content: HTMLElement, onChange: () => void) {
    this.#content = content;
    this.#observer = new MutationObserver(records => {
      for (const { target } of records) {
        let node: Node | null = target;
        while (node && node.parentNode !== content)
          node = node.parentNode;
        if (node)
          this.#blocks.delete(node as Element);
      }
      onChange();
    });
    this.#observer.observe(content, { childList: true, characterData: true, subtree: true });
  }

  find(query: string, matchCase: boolean): Hit[] {
    const hits: Hit[] = [];
    if (!query)
      return hits;
    for (const child of this.#content.children) {
      let blocks = this.#blocks.get(child);
      if (!blocks)
        this.#blocks.set(child, blocks = readBlocks(child));
      for (const block of blocks)
        for (const start of findPositions(block.text, query, matchCase))
          hits.push({ block, start, end: start + query.length });
    }
    return hits;
  }

  dispose() {
    this.#observer.disconnect();
  }
}

export function getRange({ block, start, end }: Hit): Range {
  const lengths = block.nodes.map(node => node.length);
  const from = locate(lengths, start, false), to = locate(lengths, end, true);
  const range = new Range;
  range.setStart(block.nodes[from.index], from.offset);
  range.setEnd(block.nodes[to.index], to.offset);
  return range;
}

/** The closed <details> that hide a hit, outermost first */
export function getFolded(hit: Hit): HTMLDetailsElement[] {
  const node = hit.block.nodes[0];
  const folded: HTMLDetailsElement[] = [];
  for (let element = node.parentElement?.closest("details"); element; element = element.parentElement?.closest("details"))
    if (!element.open && !element.querySelector(":scope > summary")?.contains(node))
      folded.unshift(element);
  return folded;
}

/** Where a hit shows: the line of what it is folded in, the visible part of a tool call's result (which scrolls by
    itself), or the hit itself */
export function getHitRect(hit: Hit): { top: number; bottom: number } {
  const folded = getFolded(hit)[0];
  if (folded)
    return (folded.querySelector(":scope > summary") ?? folded).getBoundingClientRect();
  const { top, bottom } = getRange(hit).getBoundingClientRect();
  const box = hit.block.nodes[0].parentElement?.closest(".tool__result, .tool__diff")?.getBoundingClientRect();
  return box ? { top: Math.min(Math.max(top, box.top), box.bottom), bottom: Math.min(Math.max(bottom, box.top), box.bottom) } : { top, bottom };
}

/** Scroll a hit into view in `scroller` and in what scrolls inside it (a tool call's result, a wide code block),
    where it isn't yet */
export function scrollToHit(hit: Hit, scroller: HTMLElement) {
  const range = getRange(hit);
  for (let element = range.startContainer.parentElement; element; element = element.parentElement) {
    const isScroller = element === scroller;
    if (isScroller || element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth) {
      const rect = range.getBoundingClientRect(), view = element.getBoundingClientRect();
      const margin = isScroller ? 30 : 0;
      if (rect.top < view.top + margin || rect.bottom > view.bottom - margin)
        element.scrollTop += (rect.top + rect.bottom - view.top - view.bottom) / 2;
      if (!isScroller && (rect.left < view.left || rect.right > view.right))
        element.scrollLeft += (rect.left + rect.right - view.left - view.right) / 2;
    }
    if (isScroller)
      break;
  }
}
