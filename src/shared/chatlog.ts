/* Downloading a conversation's HTML log (see "The log in the workspace's folder" in doc/conversations.md): the request
   path, which the backend serves behind the same access control as everything else (server/http.ts), and the file
   name in its Content-Disposition header. Used by the backend, the UI and the VS Code extension */

const logPathPrefix = "/conversation-log/";

/** The path that downloads the log of a conversation: GET /conversation-log/<workspace id>/<conversation id> */
export function chatLogPath(workspaceId: string, convId: string) {
  return `${logPathPrefix}${encodeURIComponent(workspaceId)}/${encodeURIComponent(convId)}`;
}

/** The workspace and conversation id of such a path (not checked yet), or null if it isn't one */
export function parseChatLogPath(pathname: string): { workspaceId: string; convId: string } | null {
  if (!pathname.startsWith(logPathPrefix))
    return null;
  const parts = pathname.slice(logPathPrefix.length).split("/");
  if (parts.length !== 2)
    return null;
  try {
    return { workspaceId: decodeURIComponent(parts[0]), convId: decodeURIComponent(parts[1]) };
  } catch {
    return null;
  }
}

/** The Content-Disposition header that downloads a file as `fileName`: the name as UTF-8 (RFC 6266), and for old
    clients an ASCII version */
export function attachmentHeader(fileName: string) {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  //RFC 5987 doesn't allow ' ( ) * unencoded, which encodeURIComponent leaves
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** The file name in a Content-Disposition header made by attachmentHeader, "" if there is none */
export function fileNameOfAttachment(header: string | null): string {
  const utf8 = /filename\*=UTF-8''([^;\s]+)/i.exec(header ?? "");
  if (utf8)
    try {
      return decodeURIComponent(utf8[1]);
    } catch {
      //fall back to the ASCII name
    }
  return /filename="([^"]*)"/i.exec(header ?? "")?.[1] ?? "";
}
