/* The inline viewer of a file reference in the chat: clicking a link to a file (a[data-file], marked by the backend,
   see server/filelinks.ts) shows the file or its changes inside the message, right below the line with the link.
   The rest of the paragraph continues below the viewer, so the line isn't broken.

   Plain DOM code, like the terminal: the message's HTML is inserted by React (dangerouslySetInnerHTML), which doesn't
   look inside it. To place the viewer, the text after the link is measured one character at a time until the first
   one on the next line (the browser's own wrap point), and the viewer is inserted there as a block. The block's
   HTML is saved first and put back when the viewer closes or moves (eg. when the chat gets narrower).
   See "File references" in doc/ui.md */

import type { DiffLine, FileDiff, FileView } from "../../server/filelinks.ts";

export type ViewerMode = "file" | "diff";

/** Where a reference is: the chat item (its data-key) and which file link in it (in document order) */
export interface RefPosition {
  itemKey: string;
  index: number;
}

export interface ViewerSource {
  loadFile(file: string, line?: number): Promise<FileView>;
  loadDiff(file: string): Promise<FileDiff>;
  /** Not there when there is no editor: the viewer then has no Open in editor */
  openInEditor?(file: string, line?: number): void;
}

/** The last mode chosen, used for the next viewer */
let lastMode: ViewerMode = "file";

/** The blocks a viewer goes into. In a table cell it goes below the table */
const blockSelector = "p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, pre";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined)
    node.textContent = text;
  return node;
}

/** The file links in a chat item, in document order */
export function getFileLinks(item: Element) {
  return [...item.querySelectorAll<HTMLAnchorElement>("a[data-file]")];
}

/** The text position of the first character after `link` that the browser put on a later line, or null if the link
    is on the block's last line */
function findWrapPoint(link: HTMLElement, block: Element): { node: Text; offset: number } | null {
  const rects = link.getClientRects();
  if (!rects.length)
    return null;
  const lineBottom = rects[rects.length - 1].bottom;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  walker.currentNode = link;
  const range = document.createRange();
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (link.contains(node))
      continue;
    for (let i = 0; i < node.length; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const rect = range.getClientRects()[0];
      if (rect && rect.top >= lineBottom - 1)
        return { node, offset: i };
    }
  }
  return null;
}

/** Insert `viewer` into `block` before the text position, splitting the inline elements it is in (strong, code, a),
    so the viewer is a direct child of the block and inherits none of their style or behaviour */
function insertAt(block: Element, viewer: HTMLElement, node: Text, offset: number) {
  let before: Node = offset ? node.splitText(offset) : node;
  while (before.parentNode && before.parentNode !== block) {
    const parent = before.parentNode as Element;
    if (parent.firstChild !== before) {
      const rest = parent.cloneNode(false) as Element;
      while (before.nextSibling)
        rest.append(before.nextSibling);
      rest.prepend(before);
      parent.after(rest);
      before = rest;
    } else {
      before = parent;
    }
  }
  block.insertBefore(viewer, before);
}

export class FileViewer {
  readonly position: RefPosition;
  readonly file: string;
  readonly line?: number;
  readonly endLine?: number;
  private source: ViewerSource;
  private onClose: () => void;
  private mode: ViewerMode = lastMode;
  private root: HTMLElement;
  private code: HTMLElement;
  private foot: HTMLElement;
  private tabs: Record<ViewerMode, HTMLButtonElement>;
  /** The block the viewer is in, and its HTML before the viewer went in */
  private placed: { block: Element; html: string; link: HTMLAnchorElement } | null = null;
  private loadId = 0;
  private resizeObserver: ResizeObserver;
  private lastWidth = 0;
  /** Where the code is scrolled to, kept as taking the viewer out of the document resets it */
  private scrollTop = 0;

  constructor(link: HTMLAnchorElement, position: RefPosition, source: ViewerSource, onClose: () => void) {
    this.position = position;
    this.file = link.dataset.file!;
    this.line = Number(link.dataset.line) || undefined;
    this.endLine = Number(link.dataset.endLine) || undefined;
    this.source = source;
    this.onClose = onClose;

    this.root = el("div", "fileview");
    this.root.setAttribute("role", "region");
    this.root.setAttribute("aria-label", `File ${this.file}`);
    this.root.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        this.close();
      }
    });
    const bar = el("div", "fileview__bar");
    const pathEl = el("span", "fileview__path");
    pathEl.title = this.file + (this.line ? `:${this.line}` : "");
    this.setPath(pathEl, this.file);
    const tabs = el("span", "fileview__tabs");
    tabs.setAttribute("role", "group");
    this.tabs = { file: el("button", "fileview__tab", "File"), diff: el("button", "fileview__tab", "Changes") };
    for (const mode of ["file", "diff"] as const) {
      this.tabs[mode].type = "button";
      this.tabs[mode].addEventListener("click", () => this.show(mode));
      tabs.append(this.tabs[mode]);
    }
    const open = el("button", "fileview__button", "Open in editor");
    open.type = "button";
    open.addEventListener("click", () => this.source.openInEditor?.(this.file, this.line));
    const close = el("button", "fileview__close", "✕");
    close.type = "button";
    close.title = "Close (Esc)";
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", () => this.close());
    bar.append(pathEl, tabs, ...this.source.openInEditor ? [open] : [], close);
    this.code = el("div", "fileview__code");
    this.code.tabIndex = 0;
    this.code.addEventListener("scroll", () => {
      if (this.code.isConnected)
        this.scrollTop = this.code.scrollTop;
    });
    this.foot = el("div", "fileview__foot");
    this.root.append(bar, this.code, this.foot);

    this.resizeObserver = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width && this.lastWidth && Math.abs(width - this.lastWidth) > 0.5)
        this.reattach();
      this.lastWidth = width;
    });

    this.place(link);
    this.show(this.mode);
  }

  /** The path in the bar: relative to its work folder once known, the file name in bold */
  private setPath(pathEl: HTMLElement, shown: string) {
    const slash = shown.lastIndexOf("/");
    pathEl.replaceChildren(shown.slice(0, slash + 1), el("b", "", shown.slice(slash + 1)), this.line ? `:${this.line}${this.endLine ? `-${this.endLine}` : ""}` : "");
  }

  /** Whether the viewer is in the document (React may have replaced the message's HTML) */
  isConnected() {
    return this.root.isConnected;
  }

  /** The link the viewer belongs to */
  getLink() {
    return this.placed?.link.isConnected ? this.placed.link : null;
  }

  /** Put the viewer below the line of `link` */
  place(link: HTMLAnchorElement) {
    const scrollTop = this.scrollTop;
    this.unplace();
    const item = link.closest(".chat__item");
    let block = link.closest(blockSelector);
    if (!block || (item && !item.contains(block)))
      block = item ?? link.parentElement!;
    const cell = block.closest("td, th");
    if (cell) { //table cells are too narrow: below the table
      const table = cell.closest("table")!;
      this.placed = { block: table, html: "", link };
      table.after(this.root);
    } else {
      this.placed = { block, html: block.innerHTML, link };
      const wrap = findWrapPoint(link, block);
      if (wrap)
        insertAt(block, this.root, wrap.node, wrap.offset);
      else
        block.append(this.root);
    }
    link.classList.add("file-link--open");
    link.setAttribute("aria-expanded", "true");
    //Point the arrow at the link
    const linkRect = link.getClientRects()[link.getClientRects().length - 1] ?? link.getBoundingClientRect();
    const rootRect = this.root.getBoundingClientRect();
    this.root.style.setProperty("--arrow-x", `${Math.max(8, Math.min(rootRect.width - 24, linkRect.left - rootRect.left + Math.min(20, linkRect.width / 2 - 6)))}px`);
    this.code.scrollTop = scrollTop;
    this.lastWidth = 0;
    this.resizeObserver.disconnect();
    this.resizeObserver.observe(item ?? block);
  }

  /** Take the viewer out, putting the block's HTML back as it was */
  private unplace() {
    this.root.remove();
    if (!this.placed)
      return;
    const { block, html, link } = this.placed;
    link.classList.remove("file-link--open");
    link.removeAttribute("aria-expanded");
    if (html && block.isConnected)
      block.innerHTML = html;
    this.placed = null;
  }

  /** Place the viewer again, eg. when the width changed: the line the link is on ends elsewhere */
  private reattach() {
    const item = this.placed?.block.closest(".chat__item");
    this.unplace();
    const link = item && getFileLinks(item)[this.position.index];
    if (link)
      this.place(link);
    else
      this.close();
  }

  private async show(mode: ViewerMode) {
    this.mode = lastMode = mode;
    for (const [key, tab] of Object.entries(this.tabs)) {
      tab.classList.toggle("fileview__tab--selected", key === mode);
      tab.setAttribute("aria-pressed", String(key === mode));
    }
    const id = ++this.loadId;
    this.code.replaceChildren(el("div", "fileview__message", "Loading…"));
    this.foot.textContent = "";
    try {
      if (mode === "file") {
        const view = await this.source.loadFile(this.file, this.line);
        if (id === this.loadId)
          this.showFile(view);
      } else {
        const diff = await this.source.loadDiff(this.file);
        if (id === this.loadId)
          this.showDiff(diff);
      }
    } catch (e) {
      if (id === this.loadId)
        this.code.replaceChildren(el("div", "fileview__message fileview__message--error", (e as Error).message));
    }
  }

  private isReferenced(line: number | undefined) {
    return line !== undefined && this.line !== undefined && line >= this.line && line <= (this.endLine ?? this.line);
  }

  private renderLine(no: number | undefined, text: string, className = "", sign?: string) {
    const row = el("div", `fileview__line ${className}`);
    if (this.isReferenced(no) && className !== "fileview__line--del")
      row.classList.add("fileview__line--ref");
    row.append(el("span", "fileview__no", no === undefined ? "" : String(no)));
    if (sign !== undefined)
      row.append(el("span", "fileview__sign", sign));
    row.append(el("span", "fileview__text", text || " "));
    return row;
  }

  private showFile(view: FileView) {
    this.setPath(this.root.querySelector(".fileview__path")!, view.relPath);
    this.code.replaceChildren(...view.lines.map((text, idx) => this.renderLine(view.firstLine + idx, text)));
    const shown = view.lines.length < view.totalLines ? ` · lines ${view.firstLine}-${view.firstLine + view.lines.length - 1} shown` : "";
    this.foot.textContent = `${view.totalLines === 1 ? "1 line" : `${view.totalLines} lines`}${shown} · in ${view.folder} · Esc closes`;
    this.scrollToReference();
  }

  private showDiff(diff: FileDiff) {
    this.setPath(this.root.querySelector(".fileview__path")!, diff.relPath);
    if (!diff.lines.length) {
      this.code.replaceChildren(el("div", "fileview__message", "No changes to show"));
    } else {
      const signs: Record<DiffLine["kind"], string> = { add: "+", del: "-", context: " ", hunk: "" };
      this.code.replaceChildren(...diff.lines.map(line => line.kind === "hunk"
        ? this.renderLine(undefined, line.text, "fileview__line--hunk", "")
        : this.renderLine(line.kind === "del" ? line.oldLine : line.newLine, line.text, `fileview__line--${line.kind}`, signs[line.kind])));
    }
    this.foot.textContent = `${diff.description}${diff.truncated ? " (too long, the rest is left out)" : ""} · Esc closes`;
    this.scrollToReference();
  }

  /** Scroll the referenced line (or in a diff the nearest change) to a third of the height */
  private scrollToReference() {
    const target = this.code.querySelector<HTMLElement>(".fileview__line--ref")
      ?? (this.mode === "diff" ? this.code.querySelector<HTMLElement>(".fileview__line--add, .fileview__line--del") : null);
    this.code.scrollTop = this.scrollTop = target ? Math.max(0, target.offsetTop - this.code.clientHeight / 3) : 0;
  }

  focus() {
    this.code.focus({ preventScroll: true });
  }

  /** Close the viewer and put the message back as it was */
  close() {
    this.resizeObserver.disconnect();
    this.loadId++;
    this.unplace();
    this.onClose();
  }

  /** Take the viewer away without telling (eg. when the chat goes away) */
  dispose() {
    this.resizeObserver.disconnect();
    this.loadId++;
    this.unplace();
  }
}
