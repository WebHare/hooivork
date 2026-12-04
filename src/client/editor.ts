/* Opening a file in the user's editor, for the file references in the chat (see "File references" in doc/ui.md).
   In the browser that is the URL of an editor that a plugin adds (eg. vscode://file/...), which the operating system
   hands to that editor: the one chosen in the settings, or the only one. Without an enabled editor there is no Open
   in editor. A host that can open files itself (the VS Code extension, see vscode/host.ts) installs its own opener */

import { chooseEditor, editorUrl, type EditorInfo } from "../shared/editors.ts";
import type { PluginInfo } from "./api.ts";
import { getPlugins, usePlugins } from "./plugins.ts";
import { getSettings, useSettings } from "./settings.ts";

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

/** The editors of the enabled plugins, in the order of the plugins */
export function availableEditors(plugins: readonly PluginInfo[]): EditorInfo[] {
  return plugins.flatMap(plugin => plugin.enabled ? plugin.editors : []);
}

function currentEditor() {
  return chooseEditor(availableEditors(getPlugins()), getSettings().editor);
}

/** Whether files can be opened in an editor: by the host, or there is an editor */
export function canOpenInEditor() {
  return opener !== null || currentEditor() !== null;
}

/** canOpenInEditor(), for React: changes when plugins are enabled or disabled */
export function useCanOpenInEditor() {
  const plugins = usePlugins();
  const settings = useSettings();
  return opener !== null || chooseEditor(availableEditors(plugins), settings.editor) !== null;
}

/** Open the file in the editor. Does nothing if there is none (see canOpenInEditor) */
export function openInEditor(file: string, line?: number) {
  if (opener) {
    opener(file, line);
    return;
  }
  const editor = currentEditor();
  if (!editor)
    return;
  //Not location.href: an external URL handler leaves the page as it is, but a failing one may show an error page
  const link = document.createElement("a");
  link.href = editorUrl(editor, file, line);
  link.click();
}
