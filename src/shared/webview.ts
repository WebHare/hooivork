/* The messages between the UI in a VS Code webview (src/client/vscode/) and the VS Code extension that hosts it
   (vscode-extension/). The webview can't reach the backend itself (its origin isn't the backend's, see "The
   transport" in doc/architecture.md), so the extension relays its API calls and its WebSocket. See
   doc/vscode-extension.md */

/** From the webview to the extension */
export type WebviewMessage =
  /** POST /api/<method>, answered with `result` */
  | { type: "call"; id: number; method: string; body: string }
  /** Like call, but without an answer */
  | { type: "callWhileLeaving"; method: string; body: string }
  /** Open a WebSocket to /ws, answered with `socket.open` or `socket.closed` */
  | { type: "socket.connect"; socketId: number }
  | { type: "socket.send"; socketId: number; data: string }
  | { type: "socket.close"; socketId: number }
  /** Let the user choose the workspace to show */
  | { type: "chooseWorkspace" }
  /** Open a file in the editor, at a line (from 1), eg. a file reference in the chat. `path` is an absolute path */
  | { type: "openFile"; path: string; line?: number }
  /** Open a workspace or conversation (convId "" for none) in the browser: a link in the chat to another workspace
      than the view's. The extension makes the URL itself, from the ids (see shared/links.ts) */
  | { type: "openInBrowser"; workspaceId: string; convId: string }
  /** Ask the user to confirm (a webview can't show confirm()), answered with `confirmed`. The first line of `message`
      is the question, the rest the details. `action` is the label of the button that agrees */
  | { type: "confirm"; id: number; message: string; action: string }
  /** Save the HTML log of a conversation (a webview can't download files): the extension fetches it from the backend
      and asks where to save it. Answered with `chatLogSaved` */
  | { type: "saveChatLog"; id: number; workspaceId: string; convId: string };

/** From the extension to the webview */
export type ExtensionMessage =
  /** The answer to a `call`. Status 0: the backend couldn't be reached, `body` is `{ error }` */
  | { type: "result"; id: number; status: number; body: unknown }
  | { type: "socket.open"; socketId: number }
  | { type: "socket.message"; socketId: number; data: string }
  /** The WebSocket is gone or couldn't be opened */
  | { type: "socket.closed"; socketId: number }
  /** Select this conversation, eg. after clicking Show on a notification */
  | { type: "select"; convId: string }
  /** The answer to a `confirm` */
  | { type: "confirmed"; id: number; ok: boolean }
  /** The answer to a `saveChatLog`: `error` is "" when it was saved, or the user cancelled */
  | { type: "chatLogSaved"; id: number; error: string };

/** What the extension puts in the webview's page, as JSON in the `data-hooivork` attribute of #root */
export interface WebviewSetup {
  /** The workspace to show, "" if none was found */
  workspaceId: string;
  /** Why no workspace was found or the backend can't be reached, shown instead of the workspace */
  problem: string;
  /** The backend's origin, eg. "http://127.0.0.1:7775": links in the chat to it are links to conversations. Not
      set when it can't be reached */
  origin?: string;
}

/** Whether a `message` event in the webview comes from the extension. VS Code's webview host (the frame around the
    webview's page, of the same origin) passes the extension's messages on with
    `activeFrame.contentWindow.postMessage(message, window.origin)`. It also sets `window.parent` (and `top`) of the
    page to the page itself, so the host's window can't be compared with. Instead: the message must have the page's own
    origin, and not come from the page itself or a frame in it. Anything else that can post to the page, eg. a page
    framed in the chat (always of another origin), must not be taken for the extension: it could pass off fake answers
    of the backend, with HTML that the chat inserts as is. `page` is the page's window: its child frames are
    page[0…length-1] */
export function isFromExtension(event: { source: unknown; origin: string }, page: { origin: string; length: number; readonly [index: number]: unknown }): boolean {
  if (event.origin !== page.origin || !event.source || event.source === page)
    return false;
  for (let i = 0; i < page.length; i++)
    if (page[i] === event.source)
      return false;
  return true;
}
