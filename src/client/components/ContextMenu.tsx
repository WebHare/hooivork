/* A context menu at a point on the screen. It takes the focus (so the arrow keys, Enter and Escape work) and gives
   it back when it closes. It closes when an item is chosen, on Escape, or when you click or scroll elsewhere */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export type MenuItem =
  | { label: string; action: () => void; disabled?: boolean; /** A key that does the same in the list, shown at the right */ shortcut?: string }
  | "separator";

export interface MenuPosition {
  x: number;
  y: number;
}

export function ContextMenu({ items, position, onClose }: { items: MenuItem[]; position: MenuPosition; onClose: () => void }) {
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState(position);
  /** Where it goes in the page: in the open modal dialog, if any. The rest of the page is behind that, and can't be clicked */
  const [host] = useState<Element>(() => [...document.querySelectorAll("dialog:modal")].at(-1) ?? document.body);
  /** The items you can choose, as indexes in `items` */
  const enabled = items.flatMap((item, idx) => item !== "separator" && !item.disabled ? [idx] : []);
  const [current, setCurrent] = useState(enabled[0] ?? -1);

  //Keep the menu on screen
  useLayoutEffect(() => {
    const rect = menu.current!.getBoundingClientRect();
    setPlace({
      x: Math.max(0, Math.min(position.x, window.innerWidth - rect.width - 4)),
      y: Math.max(0, Math.min(position.y, window.innerHeight - rect.height - 4))
    });
  }, [position]);

  useEffect(() => {
    const returnFocus = document.activeElement as HTMLElement | null;
    const menuElement = menu.current!;
    menuElement.focus();
    const close = (event: Event) => {
      if (!menu.current?.contains(event.target as Node))
        onClose();
    };
    const closeNow = () => onClose();
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("scroll", close, true);
    window.addEventListener("blur", closeNow);
    window.addEventListener("resize", closeNow);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("scroll", close, true);
      window.removeEventListener("blur", closeNow);
      window.removeEventListener("resize", closeNow);
      //Unless the chosen action put the focus somewhere (eg. in an editor)
      if (!document.activeElement || document.activeElement === document.body || menuElement.contains(document.activeElement))
        returnFocus?.focus();
    };
  }, [onClose]);

  function choose(idx: number) {
    const item = items[idx];
    if (item && item !== "separator" && !item.disabled) {
      onClose();
      item.action();
    }
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const pos = enabled.indexOf(current);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const step = event.key === "ArrowDown" ? 1 : -1;
      setCurrent(enabled[(pos + step + enabled.length) % enabled.length] ?? -1);
    } else if (event.key === "Home") {
      setCurrent(enabled[0] ?? -1);
    } else if (event.key === "End") {
      setCurrent(enabled.at(-1) ?? -1);
    } else if (event.key === "Enter" || event.key === " ") {
      choose(current);
    } else if (event.key === "Escape" || event.key === "Tab") {
      onClose();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return createPortal(
    <div ref={menu} className="contextmenu" role="menu" tabIndex={-1} style={{ left: place.x, top: place.y }} onKeyDown={onKeyDown}
      aria-activedescendant={current >= 0 ? `contextmenu-${current}` : undefined} onContextMenu={e => e.preventDefault()}>
      {items.map((item, idx) => item === "separator"
        ? <div key={idx} className="contextmenu__separator" role="separator" />
        : <div key={idx} id={`contextmenu-${idx}`} role="menuitem" aria-disabled={item.disabled || undefined}
          className={`contextmenu__item${idx === current ? " contextmenu__item--current" : ""}`}
          onPointerMove={() => !item.disabled && setCurrent(idx)} onClick={() => choose(idx)}>
          {item.label}{item.shortcut && <span className="contextmenu__shortcut">{item.shortcut}</span>}
        </div>)}
    </div>,
    host);
}
