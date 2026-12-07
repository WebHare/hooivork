/* The backend's HTTP requests: the access control (auth.ts) for every one of them, then the API (POST /api/<call>),
   the download of a conversation's log (GET /conversation-log/…) and the UI (`fallback`: Vite or the built files).
   The WebSocket's upgrade requests are in main.ts */

import type * as http from "node:http";
import type { Auth } from "./auth.ts";
import { getChatLogDownload } from "./chatlog.ts";
import { isValidConversationId, isValidTaskId } from "./config.ts";
import { attachmentHeader, parseChatLogPath } from "../shared/chatlog.ts";
import { maxImageBytes, maxPromptImages } from "../shared/images.ts";
import { maxPromptFilesBytes } from "../shared/files.ts";

/** Large enough for a message with the most images (maxPromptImages of maxImageBytes) and files (maxPromptFilesBytes)
    it may have, as base64 */
const maxBodySize = Math.ceil((maxPromptImages * maxImageBytes + maxPromptFilesBytes) * 4 / 3) + 10 * 1024 * 1024;

export function sendText(res: http.ServerResponse, status: number, text: string) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(text);
}

function sendJSON(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBodySize)
      throw new Error("Request too large");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : undefined;
}

/** GET /conversation-log/<task id>/<conversation id>: the conversation's HTML log as a file to save */
async function sendChatLog(res: http.ServerResponse, taskId: string, convId: string) {
  if (!isValidTaskId(taskId) || !isValidConversationId(convId))
    return sendText(res, 400, "Invalid workspace or conversation id");
  const log = await getChatLogDownload(taskId, convId);
  if (!log)
    return sendText(res, 404, "This conversation has no log yet: it is written when Claude's first turn ends");
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-disposition": attachmentHeader(log.fileName),
    "content-length": log.html.length,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(log.html);
}

export interface RequestHandlerOptions {
  auth: Auth;
  /** The API calls, by name (see api.ts) */
  api: Record<string, (params: unknown) => Promise<unknown>>;
  /** Everything else, once the request passed the access control: the UI */
  fallback: (req: http.IncomingMessage, res: http.ServerResponse) => void;
}

export function createRequestHandler({ auth, api, fallback }: RequestHandlerOptions): http.RequestListener {
  return (req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (!auth.isOurs(req))
        return sendText(res, 403, "Forbidden");

      //The URL printed at startup: store the token in a cookie and get it out of the address bar
      if (req.method === "GET" && url.searchParams.has("token")) {
        if (!auth.isValidToken(url.searchParams.get("token")))
          return sendText(res, 403, "Invalid token");
        res.writeHead(302, { "set-cookie": auth.getCookieHeader(), location: "/" });
        return res.end();
      }
      if (!auth.hasValidCookie(req))
        return sendText(res, 401, "Not logged in. Open the URL that Hooivork printed when it started (it contains the access token).");

      if (url.pathname.startsWith("/api/")) {
        const method = url.pathname.slice(5);
        if (req.method !== "POST" || !Object.hasOwn(api, method))
          return sendJSON(res, 404, { error: `No such API call '${method}'` });
        try {
          return sendJSON(res, 200, { result: await api[method](await readBody(req)) ?? null });
        } catch (e) {
          return sendJSON(res, 400, { error: (e as Error).message });
        }
      }

      const log = parseChatLogPath(url.pathname);
      if (log) {
        if (req.method !== "GET")
          return sendText(res, 405, "Method not allowed");
        return await sendChatLog(res, log.taskId, log.convId);
      }

      fallback(req, res);
    })().catch(e => {
      console.error(e);
      if (!res.headersSent)
        sendText(res, 500, "Internal error");
      else
        res.destroy();
    });
  };
}
