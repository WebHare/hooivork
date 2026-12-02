/* A path that, when it doesn't fit, leaves out whole folders in the middle ("~/projects/…/addons/name"), so the last
   part stays visible. Only when "…/name" doesn't fit either, the name is cut off at its end. The text is set and
   measured directly in the DOM, again whenever the element's width changes */

import { useLayoutEffect, useRef } from "react";
import { shortenedPaths } from "../shortpath.ts";

export function PathText({ path }: { path: string }) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const el = ref.current!;
    const forms = shortenedPaths(path);
    let width = -1;
    const fit = () => {
      if (el.clientWidth === width)
        return;
      width = el.clientWidth;
      for (const form of forms) {
        el.textContent = form;
        if (el.scrollWidth <= el.clientWidth)
          return;
      }
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [path]);

  return <span ref={ref} className="pathtext" />;
}
