/* A callback that keeps the same identity from render to render, but always calls the function of the latest render.
   For the props of a component wrapped in memo() (eg. the lists), so it doesn't render again just because its parent
   made a new function for an event handler. Only for event handlers and the like: not for functions called while
   rendering, as it calls the function of the latest committed render */

import { useCallback, useLayoutEffect, useRef } from "react";

export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}
