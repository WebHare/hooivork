/* The UI inside a VS Code webview: what it asks of the extension besides the transport (see transport.ts), and
   what the extension put in the page */

import { vscode } from "./transport.ts"; //first: see there
import type { ExtensionMessage, WebviewSetup } from "../../shared/webview.ts";
import type { ConversationLink } from "../../shared/links.ts";
import { setFileOpener } from "../editor.ts";

const selectListeners = new Set<(convId: string) => void>();

window.addEventListener("message", (event: MessageEvent<ExtensionMessage>) => {
  const msg = event.data;
  if (msg.type === "select")
    for (const listener of selectListeners)
      listener(msg.convId);
});

//A click on a file reference opens it in VS Code, next to the view
setFileOpener((file, line) => vscode.postMessage({ type: "openFile", path: file, ...line ? { line } : {} }));

/** What the extension put in the page */
export const setup = JSON.parse(document.getElementById("root")!.dataset.hooivork ?? "{}") as WebviewSetup;

/** Open a workspace or conversation in the browser (see "Links to conversations" in doc/vscode-extension.md) */
export function openInBrowser(link: ConversationLink) {
  vscode.postMessage({ type: "openInBrowser", taskId: link.taskId, convId: link.convId });
}

/** Let the user choose another workspace (the extension reloads the webview with it) */
export function chooseWorkspace() {
  vscode.postMessage({ type: "chooseWorkspace" });
}

/** Listen to the extension asking to select a conversation. Returns the function to stop listening */
export function onSelectConversation(listener: (convId: string) => void) {
  selectListeners.add(listener);
  return () => void selectListeners.delete(listener);
}
