/* The global settings, used by the backend (server/settings.ts, which stores them) and the UI. See doc/settings.md */

export interface Settings {
  /** Which key sends the message in the message box. "mod-enter": ⌘Enter (Ctrl+Enter), Enter adds a new line.
      "enter": Enter, Shift+Enter adds a new line */
  sendKey: "mod-enter" | "enter";
  /** Whether runs of consecutive tool calls in a chat are shown as one line that you can expand */
  collapseToolCalls: boolean;
}

export const defaultSettings: Settings = {
  sendKey: "mod-enter",
  collapseToolCalls: true
};

export const sendKeys: ReadonlyArray<Settings["sendKey"]> = ["mod-enter", "enter"];
