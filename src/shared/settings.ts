/* The global settings, used by the backend (server/settings.ts, which stores them) and the UI. See doc/settings.md */

export interface Settings {
  /** Which key sends the message in the message box. "mod-enter": ⌘Enter (Ctrl+Enter), Enter adds a new line.
      "enter": Enter, Shift+Enter adds a new line */
  sendKey: "mod-enter" | "enter";
}

export const defaultSettings: Settings = {
  sendKey: "mod-enter"
};

export const sendKeys: ReadonlyArray<Settings["sendKey"]> = ["mod-enter", "enter"];
