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
  /** The editor that Open in editor opens a file in (in the browser, through the editor's URL scheme) */
  editor: "vscode" | "nova";
}

export const defaultSettings: Settings = {
  sendKey: "mod-enter",
  collapseToolCalls: true,
  blockerMaxChecks: 50,
  blockerMaxInterval: 240,
  blockerModel: "haiku",
  editor: "vscode"
};

export const sendKeys: ReadonlyArray<Settings["sendKey"]> = ["mod-enter", "enter"];

export const blockerModels: ReadonlyArray<readonly [Settings["blockerModel"], string]> = [["haiku", "Haiku"], ["sonnet", "Sonnet"], ["opus", "Opus"]];

export const editors: ReadonlyArray<readonly [Settings["editor"], string]> = [["vscode", "VS Code"], ["nova", "Nova"]];

/** The URL that opens `file` (an absolute path) at `line` in the editor. The operating system hands it to the editor */
export function editorUrl(editor: Settings["editor"], file: string, line?: number) {
  if (editor === "nova")
    return `nova://open?path=${encodeURIComponent(file)}${line ? `&line=${line}` : ""}`;
  return `vscode://file${encodeURI(file)}${line ? `:${line}` : ""}`;
}

/** The ranges of the number settings: [minimum, maximum] */
export const blockerMaxChecksRange = [1, 1000] as const;
export const blockerMaxIntervalRange = [5, 7 * 24 * 60] as const;

/** The shortest time between two checks of a blocker, in minutes */
export const blockerMinInterval = 5;
