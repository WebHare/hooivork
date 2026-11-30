/* State that is remembered in this browser (localStorage), under "hooivork.<key>" */

import { useCallback, useState } from "react";

export function useStoredState(key: string, initial: string) {
  const [value, setValue] = useState(() => localStorage.getItem(`hooivork.${key}`) ?? initial);
  const store = useCallback((newValue: string) => {
    localStorage.setItem(`hooivork.${key}`, newValue);
    setValue(newValue);
  }, [key]);
  return [value, store] as const;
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
