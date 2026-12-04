/* The global settings, used by the backend (server/settings.ts, which stores them) and the UI. See doc/settings.md */

export interface Settings {
  /** Which key sends the message in the message box. "mod-enter": ⌘Enter (Ctrl+Enter), Enter adds a new line.
      "enter": Enter, Shift+Enter adds a new line */
  sendKey: "mod-enter" | "enter";
  /** Whether runs of consecutive tool calls in a chat are shown as one line that you can expand */
  collapseToolCalls: boolean;
  /** How many times a blocker is checked before it stops (since it was accepted or last resumed). Also how many
      checks of a blocker keep their full history */
  blockerMaxChecks: number;
  /** The longest time between two checks of a blocker, in minutes: the backoff stops growing there */
  blockerMaxInterval: number;
  /** The model that checks blockers */
  blockerModel: "haiku" | "sonnet" | "opus";
  /** The editor that Open in editor opens a file in: the id of an editor a plugin adds ("<plugin>:<id>", see
      shared/editors.ts). Empty, or an editor that isn't available: the first one that is */
  editor: string;
}

export const defaultSettings: Settings = {
  sendKey: "mod-enter",
  collapseToolCalls: true,
  blockerMaxChecks: 50,
  blockerMaxInterval: 240,
  blockerModel: "haiku",
  editor: ""
};

export const sendKeys: ReadonlyArray<Settings["sendKey"]> = ["mod-enter", "enter"];

export const blockerModels: ReadonlyArray<readonly [Settings["blockerModel"], string]> = [["haiku", "Haiku"], ["sonnet", "Sonnet"], ["opus", "Opus"]];

/** The form of an editor's id, "<plugin>:<id>" */
export const editorIdPattern = /^[a-z0-9_-]+:[a-z0-9_-]+$/i;

/** The ranges of the number settings: [minimum, maximum] */
export const blockerMaxChecksRange = [1, 1000] as const;
export const blockerMaxIntervalRange = [5, 7 * 24 * 60] as const;

/** The shortest time between two checks of a blocker, in minutes */
export const blockerMinInterval = 5;
