/* Opening a file in the user's editor, for the file references in the chat (see "File references" in doc/ui.md).
   In the browser that is the URL of the editor chosen in the settings (eg. vscode://file/...), which the operating
   system hands to that editor. A host
   that can open files itself (the VS Code extension, see vscode/host.ts) installs its own opener */

import { editorUrl } from "../shared/settings.ts";
import { getSettings } from "./settings.ts";

export type FileOpener = (file: string, line?: number) => void;

let opener: FileOpener | null = null;

/** Let the host open files. Install it before the UI renders */
export function setFileOpener(open: FileOpener) {
  opener = open;
}

/** Whether the host opens files itself: a click on a reference then opens the file instead of the inline viewer */
export function hostOpensFiles() {
  return opener !== null;
}


export function openInEditor(file: string, line?: number) {
  if (opener) {
    opener(file, line);
    return;
  }
  //Not location.href: an external URL handler leaves the page as it is, but a failing one may show an error page
  const link = document.createElement("a");
  link.href = editorUrl(getSettings().editor, file, line);
  link.click();
}
