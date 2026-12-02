/* State that is remembered in this browser (localStorage), under "hooivork.<key>" */

import { useCallback, useState } from "react";

/** `override`: the value to start with instead of the stored one (it is only stored once it is set) */
export function useStoredState(key: string, initial: string, override?: string) {
  const [value, setValue] = useState(() => override ?? readStored(key) ?? initial);
  const store = useCallback((newValue: string) => {
    localStorage.setItem(`hooivork.${key}`, newValue);
    setValue(newValue);
  }, [key]);
  return [value, store] as const;
}

/** The stored value, null if there is none */
export function readStored(key: string): string | null {
  return localStorage.getItem(`hooivork.${key}`);
}

/** Read a JSON value stored with storeJSON, or undefined if there is none (or it can't be parsed) */
export function readStoredJSON(key: string): unknown {
  try {
    const text = localStorage.getItem(`hooivork.${key}`);
    return text ? JSON.parse(text) as unknown : undefined;
  } catch {
    return undefined;
  }
}

export function storeJSON(key: string, value: unknown) {
  localStorage.setItem(`hooivork.${key}`, JSON.stringify(value));
}
