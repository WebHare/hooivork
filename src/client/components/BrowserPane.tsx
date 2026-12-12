/* The Browser tab of a conversation: the screencast of the conversation's browser (see doc/browser.md), with a toolbar
   to navigate it. The page runs in the backend: this shows its frames, and sends the mouse, the keyboard, the wheel
   and pasted text back. While the tab is active the page is sized to fit it, unless Claude emulates a device's size
   (browser_emulate): then it shows that size, at most at its real size, and the toolbar says so.
   In the Electron app (doc/electron.md) the page is a native view instead: this places it over the tab's screen, and
   hides it while a dialog of Hooivork's own is open, which it would cover */

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { BrowserDialog, BrowserFrame, BrowserInput, BrowserState } from "../../shared/browser.ts";
import { describeEmulation } from "../../shared/browser.ts";
import type { BrowserRect, HooivorkElectron } from "../../shared/electron.ts";
import { api } from "../api.ts";
import { socket } from "../socket.ts";

/** CDP's modifier bits: Alt 1, Ctrl 2, Meta 4, Shift 8 */
function modifiers(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
}

const mouseButtons = ["left", "middle", "right"] as const;

/** The Electron app's bridge, when Hooivork runs in it: then the browser shows natively */
const electron = (window as { hooivorkElectron?: HooivorkElectron }).hooivorkElectron;

/** Whether a dialog or popup of Hooivork's own is open: the native view would cover it */
function hooivorkDialogOpen() {
  return Boolean(document.querySelector("dialog[open], [role=dialog]"));
}

/** `active`: the tab is shown. Only then does it watch the screencast */
export function BrowserPane({ state, active, run }: { state: BrowserState; active: boolean; run: (action: () => Promise<unknown>) => void }) {
  const { convId } = state;
  const [frame, setFrame] = useState<BrowserFrame | null>(null);
  const [address, setAddress] = useState(state.url);
  const [editing, setEditing] = useState(false);
  const screen = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  /** Where the page is drawn in the screen, and its size in CSS pixels, to map the mouse to the page */
  const frameRef = useRef<BrowserFrame | null>(null);
  frameRef.current = frame;
  const pendingMove = useRef<BrowserInput | null>(null);

  useEffect(() => {
    if (!editing)
      setAddress(state.url === "about:blank" ? "" : state.url);
  }, [state.url, editing]);

  //Another conversation's browser: don't show this one's last frame. Coming back to the tab keeps it until a new one
  useEffect(() => setFrame(null), [convId]);

  //In Electron: place the native view over the screen while the tab is shown, and follow it when the layout changes
  useEffect(() => {
    if (!active || !electron)
      return;
    const element = screen.current!;
    let last = "";
    const place = () => {
      const box = element.getBoundingClientRect();
      const rect: BrowserRect | null = box.width > 0 && box.height > 0 && !hooivorkDialogOpen()
        ? { x: box.left, y: box.top, width: box.width, height: box.height }
        : null;
      const key = JSON.stringify(rect);
      if (key !== last) {
        last = key;
        electron.showBrowser(convId, rect);
      }
    };
    //At most once per frame: the chat changes the page a lot while Claude writes
    let frameRequest = 0;
    const schedule = () => {
      frameRequest ||= requestAnimationFrame(() => {
        frameRequest = 0;
        place();
      });
    };
    place();
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    //Dialogs open and close, and the layout moves (eg. the sidebar) without the screen changing size
    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "role", "hidden", "class"] });
    window.addEventListener("resize", schedule);
    const timer = setInterval(schedule, 500);
    return () => {
      observer.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
      clearInterval(timer);
      cancelAnimationFrame(frameRequest);
      electron.showBrowser(convId, null);
    };
  }, [active, convId]);

  //The screencast: watch it while the tab is shown, at the screen's size, also again after reconnecting
  useEffect(() => {
    if (!active || electron)
      return;
    const element = screen.current!;
    let size = { width: 0, height: 0 };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = () => {
      if (size.width > 0 && size.height > 0)
        socket.send({ type: "browser.watch", convId, width: size.width, height: size.height });
    };
    const observer = new ResizeObserver(() => {
      size = { width: Math.floor(element.clientWidth), height: Math.floor(element.clientHeight) };
      clearTimeout(timer);
      timer = setTimeout(watch, 150); //resizing the page restarts the screencast: not on every pixel
    });
    observer.observe(element);
    const stopMessages = socket.subscribe(msg => {
      if (msg.type === "browser.frame" && msg.convId === convId)
        setFrame(msg.frame);
    });
    const stopConnection = socket.onConnection(connected => {
      if (connected)
        watch();
    });
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      stopMessages();
      stopConnection();
      socket.send({ type: "browser.watch", convId: null, width: 0, height: 0 });
    };
  }, [active, convId]);

  //The wheel needs a listener that may prevent scrolling Hooivork itself
  useEffect(() => {
    const element = screen.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const point = toPage(e);
      if (point)
        send({ kind: "wheel", ...point, deltaX: e.deltaX, deltaY: e.deltaY, modifiers: modifiers(e) });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  });

  function send(input: BrowserInput) {
    socket.send({ type: "browser.input", convId, input });
  }

  /** The point in the page (CSS pixels) under the mouse, null outside it (`clamp`: the nearest point of the page
      instead). The image is scaled to fit (contain) */
  function toPage(e: { clientX: number; clientY: number }, clamp = false) {
    const shown = frameRef.current;
    const img = image.current;
    if (!shown || !img)
      return null;
    const rect = img.getBoundingClientRect();
    const scale = Math.min(rect.width / shown.width, rect.height / shown.height);
    const left = rect.left + (rect.width - shown.width * scale) / 2;
    const top = rect.top + (rect.height - shown.height * scale) / 2;
    let x = (e.clientX - left) / scale;
    let y = (e.clientY - top) / scale;
    if (clamp) {
      x = Math.min(shown.width, Math.max(0, x));
      y = Math.min(shown.height, Math.max(0, y));
    }
    return x >= 0 && y >= 0 && x <= shown.width && y <= shown.height ? { x: Math.round(x), y: Math.round(y) } : null;
  }

  function onMouse(e: MouseEvent, type: "mousePressed" | "mouseReleased" | "mouseMoved") {
    //A drag that leaves the page still moves, and is let go of, in the page: else the page keeps the button pressed
    const point = toPage(e, type === "mouseReleased" || (type === "mouseMoved" && e.buttons !== 0));
    if (!point)
      return;
    if (type === "mousePressed")
      screen.current!.focus();
    const input: BrowserInput = { kind: "mouse", type, ...point, button: type === "mouseMoved" ? (e.buttons & 1 ? "left" : "none") : mouseButtons[e.button] ?? "left", clickCount: type === "mouseMoved" ? 0 : Math.min(3, Math.max(1, e.detail)), modifiers: modifiers(e) };
    if (type !== "mouseMoved") {
      pendingMove.current = null;
      send(input);
      return;
    }
    //At most one move per animation frame
    if (!pendingMove.current)
      requestAnimationFrame(() => {
        if (pendingMove.current)
          send(pendingMove.current);
        pendingMove.current = null;
      });
    pendingMove.current = input;
  }

  function onKey(e: KeyboardEvent, type: "keyDown" | "keyUp") {
    if (e.key === "F12")
      return; //Hooivork's own developer tools
    e.preventDefault();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
      if (type === "keyDown")
        void navigator.clipboard?.readText().then(text => text && send({ kind: "text", text })).catch(() => { });
      return;
    }
    const text = type === "keyDown" && e.key.length === 1 && !e.ctrlKey && !e.metaKey ? e.key : e.key === "Enter" && type === "keyDown" ? "\r" : "";
    send({ kind: "key", type, key: e.key.slice(0, 32), code: e.code.slice(0, 32), keyCode: e.keyCode & 255, text, modifiers: modifiers(e.nativeEvent) });
  }

  function go() {
    const url = address.trim();
    setEditing(false);
    if (url)
      run(() => api.navigateBrowser({ convId, url }));
  }

  return (
    <div className="pane browser">
      <div className="pane__bar browser__toolbar">
        <button title="Back" disabled={!state.canGoBack} onClick={() => run(() => api.navigateBrowser({ convId, action: "back" }))}>←</button>
        <button title="Forward" disabled={!state.canGoForward} onClick={() => run(() => api.navigateBrowser({ convId, action: "forward" }))}>→</button>
        <button title="Reload" onClick={() => run(() => api.navigateBrowser({ convId, action: "reload" }))}>{state.loading ? "×" : "↻"}</button>
        <input type="url" className="browser__address" value={address} placeholder="Address" spellCheck={false}
          onChange={e => {
            setEditing(true);
            setAddress(e.target.value);
          }}
          onKeyDown={e => {
            if (e.key === "Enter")
              go();
            else if (e.key === "Escape") {
              setEditing(false);
              setAddress(state.url);
            }
          }}
          onBlur={() => setEditing(false)} />
        {state.emulation &&
          <span className="browser__emulation" title="Claude emulates a device (browser_emulate)">
            {describeEmulation(state.emulation)}
            <button title="Stop emulating" onClick={() => run(() => api.stopBrowserEmulation({ convId }))}>×</button>
          </span>}
      </div>
      {state.dialog && <BrowserDialogBar convId={convId} dialog={state.dialog} run={run} />}
      <div ref={screen} className="browser__screen" tabIndex={0}
        onPointerDown={e => {
          if (!electron) //the mouse events keep coming here until the button is let go of, also outside the screen
            e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onMouseDown={e => onMouse(e, "mousePressed")}
        onMouseUp={e => onMouse(e, "mouseReleased")}
        onMouseMove={e => onMouse(e, "mouseMoved")}
        onContextMenu={e => e.preventDefault()}
        onKeyDown={e => onKey(e, "keyDown")}
        onKeyUp={e => onKey(e, "keyUp")}
        onPaste={e => {
          e.preventDefault();
          const text = e.clipboardData.getData("text/plain");
          if (text)
            send({ kind: "text", text });
        }}>
        {electron
          ? null //the native view shows here
          : frame
          ? <img ref={image} className="browser__frame" src={`data:image/jpeg;base64,${frame.data}`} alt={state.title || state.url} draggable={false}
            //An emulated size isn't the tab's: show it no larger than it is
            style={state.emulation ? { maxWidth: frame.width, maxHeight: frame.height } : undefined} />
          : <div className="empty">Loading…</div>}
      </div>
    </div>
  );
}

/** The dialog (alert, confirm, prompt) the page waits for: answer it here, or Claude does with browser_handle_dialog */
function BrowserDialogBar({ convId, dialog, run }: { convId: string; dialog: BrowserDialog; run: (action: () => Promise<unknown>) => void }) {
  const [promptText, setPromptText] = useState(dialog.defaultValue);
  useEffect(() => setPromptText(dialog.defaultValue), [dialog]);
  const answer = (accept: boolean) => run(() => api.handleBrowserDialog({ convId, accept, promptText: dialog.type === "prompt" ? promptText : undefined }));
  return (
    <div className="pane__bar browser__dialog" role="alertdialog" aria-label={`The page's ${dialog.type}`}>
      <span className="browser__dialog-message">{dialog.message || `The page shows a ${dialog.type}`}</span>
      {dialog.type === "prompt" && <input type="text" value={promptText} onChange={e => setPromptText(e.target.value)} onKeyDown={e => e.key === "Enter" && answer(true)} />}
      <button onClick={() => answer(true)}>OK</button>
      {dialog.type !== "alert" && <button onClick={() => answer(false)}>Cancel</button>}
    </div>
  );
}
