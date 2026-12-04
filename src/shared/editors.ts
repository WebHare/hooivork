/* The editors that files can be opened in from the chat (Open in editor). Plugins add them (see `editors` in
   server/plugins.ts and doc/plugins.md); the setting `editor` (shared/settings.ts) chooses one. Used by the backend
   and the UI */

/** An editor as the UI gets it: the browser opens its URL, which the operating system hands to the editor */
export interface EditorInfo {
  /** "<plugin name>:<id>", eg. "vscode:vscode" */
  id: string;
  /** Its name, eg. "VS Code" */
  title: string;
  /** The URL that opens a file, with the placeholders {path} (the absolute path, encoded as a URL's path) and
      {pathParam} (encoded as a query parameter), eg. "vscode://file{path}" */
  url: string;
  /** The URL that opens a file at a line, with {line} as well, eg. "vscode://file{path}:{line}" */
  lineUrl: string;
}

/** The URL that opens `file` (an absolute path), at `line` if given, in the editor */
export function editorUrl(editor: EditorInfo, file: string, line?: number) {
  const values: Record<string, string> = { path: encodeURI(file), pathParam: encodeURIComponent(file), line: String(line ?? "") };
  return (line ? editor.lineUrl : editor.url).replace(/\{(path|pathParam|line)\}/g, (_, name: string) => values[name]);
}

/** The editor that opens files: the one of the setting if it's available, otherwise the first one. null if there are
    none */
export function chooseEditor(editors: readonly EditorInfo[], setting: string): EditorInfo | null {
  return editors.find(editor => editor.id === setting) ?? editors[0] ?? null;
}
