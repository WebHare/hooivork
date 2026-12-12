/* The conversation's browser (see doc/browser.md): what the backend and the Browser tab exchange about it */

/** A conversation's open browser, as the Browser tab shows it */
export interface BrowserState {
  workspaceId: string;
  convId: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** A dialog of the page that waits for an answer (the page is blocked until then) */
  dialog: BrowserDialog | null;
  /** The size of the page, in CSS pixels. Frames and input coordinates use it */
  width: number;
  height: number;
}

export interface BrowserDialog {
  type: string;
  message: string;
  /** The text a prompt starts with */
  defaultValue: string;
}

/** One frame of the screencast: a JPEG of the page at `width` by `height` CSS pixels (the image itself may be
    scaled) */
export interface BrowserFrame {
  data: string;
  width: number;
  height: number;
}

export type BrowserModifiers = number; //CDP's bit field: Alt 1, Ctrl 2, Meta 4, Shift 8

/** Input from the Browser tab, in the page's CSS pixels */
export type BrowserInput =
  | { kind: "mouse"; type: "mousePressed" | "mouseReleased" | "mouseMoved"; x: number; y: number; button: "none" | "left" | "middle" | "right"; clickCount: number; modifiers: BrowserModifiers }
  | { kind: "wheel"; x: number; y: number; deltaX: number; deltaY: number; modifiers: BrowserModifiers }
  | { kind: "key"; type: "keyDown" | "keyUp"; key: string; code: string; keyCode: number; text: string; modifiers: BrowserModifiers }
  /** Pasted or composed text, inserted as it is */
  | { kind: "text"; text: string };

/** The smallest and largest page size the Browser tab may ask for */
export const browserSizeRange = { min: 200, max: 4096 };

const mouseTypes = new Set(["mousePressed", "mouseReleased", "mouseMoved"]);
const mouseButtons = new Set(["none", "left", "middle", "right"]);
const keyTypes = new Set(["keyDown", "keyUp"]);

function isNum(value: unknown, min = -1e6, max = 1e6): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function isStr(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

/** Whether a message from a browser is valid input. The backend passes it on to the page as it is, so check every field */
export function isBrowserInput(input: unknown): input is BrowserInput {
  if (typeof input !== "object" || input === null)
    return false;
  const i = input as Record<string, unknown>;
  switch (i.kind) {
    case "mouse":
      return mouseTypes.has(i.type as string) && isNum(i.x) && isNum(i.y) && mouseButtons.has(i.button as string) && isNum(i.clickCount, 0, 3) && isNum(i.modifiers, 0, 15);
    case "wheel":
      return isNum(i.x) && isNum(i.y) && isNum(i.deltaX) && isNum(i.deltaY) && isNum(i.modifiers, 0, 15);
    case "key":
      return keyTypes.has(i.type as string) && isStr(i.key, 32) && isStr(i.code, 32) && isNum(i.keyCode, 0, 255) && isStr(i.text, 4) && isNum(i.modifiers, 0, 15);
    case "text":
      return isStr(i.text, 100_000);
    default:
      return false;
  }
}
