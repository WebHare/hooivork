/* A web page Claude embedded in the chat with show_page (server/pagetool.ts): a frame with a title bar, that the user
   can resize, reload, maximize, open in the browser and close. The page can tell it things with postMessage (the
   messages of MCP Apps that a view sends its host, see "Messages from the page" in doc/conversations.md).

   The iframe is kept as long as this component is: ChatPane draws it with the item's key, outside the item HTML that
   React replaces. Moving or removing an iframe reloads its page, so maximizing changes its position (CSS), it doesn't
   move it. When the chat is drawn again (eg. after switching conversations), a page that isn't new shows a
   placeholder instead of loading by itself: a single-use link can't be opened twice */

import { useCallback, useEffect, useRef, useState } from "react";
import { minPageHeight, type PageInfo } from "../../shared/pages.ts";
import { restoreToDraft } from "../drafts.ts";
import { readStoredJSON, storeJSON } from "../storedstate.ts";

/** What is remembered of a page in this browser, by its call's id */
interface StoredPage {
  /** The height the user dragged it to */
  height?: number;
  /** It was loaded once (a single-use link is then used up) */
  opened?: boolean;
  closed?: boolean;
  /** What the page reported when it closed, as JSON */
  result?: string;
}

const pagesKey = "pages";
const originHeightsKey = "pageOriginHeights";
/** How many pages (and origins) are remembered: the most recent ones */
const maxStored = 200;
/** A message from the page larger than this (as JSON) is ignored */
const maxMessageLength = 4096;
/** A result longer than this is cut off */
const maxResultLength = 2048;

function readMap<T>(key: string): Record<string, T> {
  const value = readStoredJSON(key);
  return value && typeof value === "object" ? value as Record<string, T> : {};
}

/** Remember `value` under `id` in the map stored at `key`, as its most recent entry */
function writeMapEntry<T>(key: string, id: string, value: T) {
  const map = readMap<T>(key);
  delete map[id];
  map[id] = value;
  const ids = Object.keys(map);
  for (const old of ids.slice(0, Math.max(0, ids.length - maxStored)))
    delete map[old];
  storeJSON(key, map);
}

function readStoredPage(id: string): StoredPage {
  return readMap<StoredPage>(pagesKey)[id] ?? {};
}

function updateStoredPage(id: string, change: StoredPage) {
  writeMapEntry(pagesKey, id, { ...readStoredPage(id), ...change });
}

/** The largest height a frame may get: 85% of the chat */
function maxHeightFor(node: HTMLElement | null) {
  const chat = node?.closest(".chat");
  return Math.max(minPageHeight, Math.round((chat?.clientHeight ?? window.innerHeight) * 0.85));
}

function clampHeight(height: number, node: HTMLElement | null) {
  return Math.round(Math.min(maxHeightFor(node), Math.max(minPageHeight, height)));
}

/** Open a web address in a new tab. Through a link, as the VS Code view opens those in the browser */
function openExternal(url: string) {
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.click();
}

type Status = "loaded" | "placeholder" | "closed";

/** `autoLoad`: the page is new (it came in while the chat was shown), so it loads by itself */
export function PageFrame({ workspaceId, convId, id, page, autoLoad }: { workspaceId: string; convId: string; id: string; page: PageInfo; autoLoad: boolean }) {
  const [stored] = useState(() => readStoredPage(id));
  const [status, setStatus] = useState<Status>(() => stored.closed ? "closed" : autoLoad && !stored.opened ? "loaded" : "placeholder");
  const [result, setResult] = useState(stored.result ?? "");
  const [height, setHeight] = useState(() => stored.height ?? readMap<number>(originHeightsKey)[page.origin] ?? page.height);
  /** The user dragged the height: then the page's own size no longer changes it */
  const userSized = useRef(stored.height !== undefined);
  const [dragging, setDragging] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [needsLogin, setNeedsLogin] = useState(false);
  /** Changed to load the page again */
  const [loadCount, setLoadCount] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);

  const load = useCallback(() => {
    updateStoredPage(id, { opened: true, closed: false });
    setNeedsLogin(false);
    setStatus("loaded");
    setLoadCount(count => count + 1);
  }, [id]);

  const close = useCallback((closedResult?: unknown) => {
    let text = "";
    if (closedResult !== undefined) {
      try {
        text = JSON.stringify(closedResult) ?? "";
      } catch {
        text = "";
      }
      if (text.length > maxResultLength)
        text = text.slice(0, maxResultLength) + "…";
    }
    updateStoredPage(id, { opened: true, closed: true, result: text || undefined });
    setResult(text);
    setMaximized(false);
    setStatus("closed");
  }, [id]);

  //It is loaded: remember that, so a single-use link isn't loaded again by itself
  useEffect(() => {
    if (status === "loaded")
      updateStoredPage(id, { opened: true });
  }, [status, id]);

  //Messages from the page: only from its own window, only those we know, and not too large
  useEffect(() => {
    if (status !== "loaded")
      return;
    function onMessage(event: MessageEvent) {
      const source = frame.current?.contentWindow;
      if (!source || event.source !== source)
        return;
      let length = Infinity;
      try {
        length = JSON.stringify(event.data)?.length ?? 0;
      } catch { /* not JSON: ignored */ }
      if (length > maxMessageLength)
        return;
      const data = event.data as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: Record<string, unknown>; type?: unknown; state?: unknown; result?: unknown } | null;
      if (!data || typeof data !== "object")
        return;
      //WebHare's launch links
      if (data.type === "webhare:launch") {
        if (data.state === "closed")
          close(data.result);
        return;
      }
      if (data.jsonrpc !== "2.0" || typeof data.method !== "string")
        return;
      const params = data.params && typeof data.params === "object" ? data.params : {};
      const reply = (answer: { result: unknown } | { error: { code: number; message: string } }) => {
        if (data.id !== undefined)
          source.postMessage({ jsonrpc: "2.0", id: data.id, ...answer }, event.origin);
      };
      switch (data.method) {
        case "ui/notifications/size-changed":
          if (typeof params.height === "number" && Number.isFinite(params.height) && !userSized.current)
            setHeight(clampHeight(params.height, root.current));
          return;
        case "ui/open-link": {
          let url: URL | null = null;
          try {
            url = new URL(String(params.url));
          } catch { /* not an address */ }
          if (url && (url.protocol === "https:" || url.protocol === "http:")) {
            openExternal(url.href);
            reply({ result: {} });
          } else {
            reply({ error: { code: -32602, message: "Only http: and https: addresses can be opened" } });
          }
          return;
        }
        case "ui/request-display-mode": {
          const mode = params.mode === "fullscreen" ? "fullscreen" : "inline";
          setMaximized(mode === "fullscreen");
          reply({ result: { mode } });
          return;
        }
        case "ui/notifications/closed":
          close(params.result);
          return;
        case "ui/notifications/needs-login":
          setNeedsLogin(true);
          return;
        default:
          reply({ error: { code: -32601, message: `Hooivork doesn't support ${data.method}` } });
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [status, close]);

  //Escape ends maximizing
  useEffect(() => {
    if (!maximized)
      return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setMaximized(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [maximized]);

  /** Ends the drag that is going on, if any */
  const endDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => endDrag.current?.(), []);

  function onHandleDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0)
      return;
    event.preventDefault();
    endDrag.current?.();
    const handle = event.currentTarget;
    try {
      handle.setPointerCapture(event.pointerId);
    } catch { /* the window's listeners below do without */ }
    const startY = event.clientY;
    const startHeight = frame.current?.getBoundingClientRect().height ?? height;
    let newHeight = startHeight;
    setDragging(true);
    const onMove = (move: PointerEvent) => {
      newHeight = clampHeight(startHeight + move.clientY - startY, root.current);
      setHeight(newHeight);
    };
    //On the window: the button may be released anywhere, also where the capture was lost
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      handle.removeEventListener("lostpointercapture", onUp);
      endDrag.current = null;
      setDragging(false);
      userSized.current = true;
      updateStoredPage(id, { height: newHeight });
      writeMapEntry(originHeightsKey, page.origin, newHeight);
    };
    endDrag.current = onUp;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    handle.addEventListener("lostpointercapture", onUp);
  }

  function sendResultToClaude() {
    restoreToDraft({ workspaceId, convId }, `${page.title} was closed${result ? `: ${result}` : "."}`, []);
  }

  const titleBar = <div className="page-frame__bar">
    <span className="page-frame__title" title={page.url}>{page.title}</span>
    <span className="page-frame__origin">{page.origin}</span>
    <span className="page-frame__buttons">
      {status === "loaded" && page.reloadable && <button type="button" title="Reload" aria-label="Reload" onClick={load}>↻</button>}
      {status === "loaded" && <button type="button" title={maximized ? "Restore (Esc)" : "Maximize"} aria-label={maximized ? "Restore" : "Maximize"} onClick={() => setMaximized(!maximized)}>{maximized ? "⤡" : "⤢"}</button>}
      <a href={page.url} target="_blank" rel="noopener noreferrer" title="Open in browser" aria-label="Open in browser">↗</a>
      {status === "loaded" && <button type="button" title="Close" aria-label="Close" onClick={() => close()}>✕</button>}
    </span>
  </div>;

  if (status === "closed")
    return <div className="page-frame page-frame--closed" ref={root}>
      {titleBar}
      <div className="page-frame__note">
        Closed{result ? <>: <code>{result}</code></> : "."}
        <span className="page-frame__actions">
          {page.reloadable && <button type="button" onClick={load}>Open again</button>}
          <button type="button" title="Put this in the message box" onClick={sendResultToClaude}>Send to Claude</button>
        </span>
      </div>
    </div>;

  if (status === "placeholder")
    return <div className="page-frame page-frame--placeholder" ref={root}>
      {titleBar}
      <div className="page-frame__note">
        {page.reloadable
          ? <button type="button" onClick={load}>Load page</button>
          : stored.opened
            ? <>This single-use link was already opened. It may still work in the browser (↗).</>
            : <>A single-use link: it can be opened once. <button type="button" onClick={load}>Open it here</button></>}
      </div>
    </div>;

  return <div className={`page-frame${maximized ? " page-frame--maximized" : ""}`} ref={root}>
    {titleBar}
    {needsLogin && <div className="page-frame__login">
      Not logged in here? Log in with Open in browser (↗){page.reloadable ? <>, then <button type="button" onClick={load}>Reload</button></> : "."}
    </div>}
    <iframe key={loadCount} ref={frame} src={page.url} title={page.title} referrerPolicy="no-referrer"
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-storage-access-by-user-activation"
      allow="clipboard-write; fullscreen; storage-access"
      style={{ height: maximized ? undefined : height, pointerEvents: dragging ? "none" : undefined }} />
    {!maximized && <div className="page-frame__handle" title="Drag to resize" onPointerDown={onHandleDown} />}
  </div>;
}
