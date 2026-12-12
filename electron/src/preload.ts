/* The Electron app's preload for the Hooivork window (see doc/electron.md): gives the Hooivork page
   window.hooivorkElectron, to place a conversation's browser (a WebContentsView) over its Browser tab and to show the
   number of waiting conversations on the dock icon. Nothing else of Electron or Node reaches the page. */

import { contextBridge, ipcRenderer } from "electron";
import type { BrowserRect, HooivorkElectron } from "../../src/shared/electron.ts";

const api: HooivorkElectron = {
  showBrowser(convId: string, rect: BrowserRect | null) {
    ipcRenderer.send("hooivork:showBrowser", String(convId), rect ? { x: Number(rect.x), y: Number(rect.y), width: Number(rect.width), height: Number(rect.height) } : null);
  },
  setBadgeCount(count: number) {
    ipcRenderer.send("hooivork:setBadgeCount", Number(count));
  }
};

contextBridge.exposeInMainWorld("hooivorkElectron", api);
