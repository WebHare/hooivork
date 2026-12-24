/* Whether the window is as narrow as a phone's. The UI then shows one thing at a time instead of columns next to each
   other: the lists, or the selected conversation (see "On a phone" in doc/ui.md). The styles for it are those under
   html.phone in app.css.

   Only once enablePhoneLayout was called, which the browser UI does (main.tsx): the VS Code view, often a narrow side
   bar, has its own layouts */

import { useSyncExternalStore } from "react";

const query = window.matchMedia("(max-width: 700px)");
let enabled = false;

function apply() {
  document.documentElement.classList.toggle("phone", enabled && query.matches);
}

/** Lay the UI out for a phone while the window is narrow */
export function enablePhoneLayout() {
  enabled = true;
  query.addEventListener("change", apply);
  apply();
}

function subscribe(listener: () => void) {
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

export function useNarrowScreen(): boolean {
  return useSyncExternalStore(subscribe, () => enabled && query.matches);
}
