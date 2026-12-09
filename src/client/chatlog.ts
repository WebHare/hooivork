/* Downloading a conversation's HTML log (Download log in the conversation's context menu, see "The log in the workspace's
   folder" in doc/conversations.md). In the browser it is fetched from the backend and saved as a download. A VS Code
   webview can't download files, so the VS Code host installs its own saver, which asks the extension to fetch the log
   and save it (see vscode/host.ts) */

import { chatLogPath, fileNameOfAttachment } from "../shared/chatlog.ts";

/** Saves the log of a conversation. Rejects with a message for the user, eg. when it has no log yet */
export type ChatLogSaver = (workspaceId: string, convId: string) => Promise<void>;

let saver: ChatLogSaver = async (workspaceId, convId) => {
  //Fetched first, not a link with `download`: that would save the error page of a log that doesn't exist yet
  const response = await fetch(chatLogPath(workspaceId, convId));
  if (!response.ok)
    throw new Error((await response.text().catch(() => "")) || `Cannot download the log (${response.status})`);
  const url = URL.createObjectURL(await response.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = fileNameOfAttachment(response.headers.get("content-disposition")) || `${convId}.html`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

/** Let the host save logs. Install it before the UI renders */
export function setChatLogSaver(save: ChatLogSaver) {
  saver = save;
}

/** Download the log of a conversation */
export function downloadChatLog(workspaceId: string, convId: string): Promise<void> {
  return saver(workspaceId, convId);
}
