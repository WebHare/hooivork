/* The Electron app's bridge (electron/src/preload.ts), when Hooivork runs in the Electron app (see doc/electron.md) */

import type { HooivorkElectron } from "../shared/electron.ts";

/** The bridge, or undefined in a browser (or the VS Code extension) */
export const electron = (window as { hooivorkElectron?: HooivorkElectron }).hooivorkElectron;

/** Where per-browser things (localStorage, the notification permission) are kept: "this browser" or "this app" */
export const thisBrowser = electron ? "this app" : "this browser";
