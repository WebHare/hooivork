/* The backend's HTTP requests: the access control (auth.ts) for every one of them, then the API (POST /api/<call>),
   the download of a conversation's log (GET /conversation-log/…), the page an MCP server's sign-in returns to
   (GET /mcp-oauth/callback) and the UI (`fallback`: Vite or the built files). The WebSocket's upgrade requests are
   in main.ts */

import type * as http from "node:http";
import sirv from "sirv";
import type { Auth } from "./auth.ts";
import { getChatLogDownload } from "./chatlog.ts";
import { isValidConversationId, isValidWorkspaceId } from "./config.ts";
import { attachmentHeader, parseChatLogPath } from "../shared/chatlog.ts";
import { maxImageBytes, maxPromptImages } from "../shared/images.ts";
import { maxPromptFilesBytes } from "../shared/files.ts";
import { callbackPath } from "./mcpsignin.ts";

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

/** GET /conversation-log/<workspace id>/<conversation id>: the conversation's HTML log as a file to save */
async function sendChatLog(res: http.ServerResponse, workspaceId: string, convId: string) {
  if (!isValidWorkspaceId(workspaceId) || !isValidConversationId(convId))
    return sendText(res, 400, "Invalid workspace or conversation id");
  const log = await getChatLogDownload(workspaceId, convId);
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

function escapeHtml(text: string) {
  return text.replaceAll(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

/** A page of its own, not the UI: for the end of an MCP server's sign-in */
function sendPage(res: http.ServerResponse, status: number, title: string, body: string, script = "") {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    //its address carries the sign-in's authorization code
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff"
  });
  res.end(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>body{font:15px system-ui,sans-serif;margin:3em;color-scheme:light dark}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>${script ? `<script>${script}</script>` : ""}</body></html>`);
}

/** Added to the address when the callback page loads itself again, so it does that only once */
const reloadParam = "hooivork_reload";

/** GET /mcp-oauth/callback without the cookie. The provider sends the browser here from its own site, and the
    cookie is SameSite=Strict, so the browser leaves it out. This page has nothing in it and does nothing but load
    the same address again: from our own page that is a same-site request, which has the cookie, and passes the
    access control like any other */
function sendCallbackReload(res: http.ServerResponse, url: URL) {
  if (url.searchParams.has(reloadParam))
    return sendText(res, 401, "Not logged in. Open the URL that Hooivork printed when it started (it contains the access token), then sign in again.");
  sendPage(res, 200, "Signing in…", "Handing the sign-in to Hooivork…",
    `const u=new URL(location.href);u.searchParams.set(${JSON.stringify(reloadParam)},"1");location.replace(u.href);`);
}

/** GET /mcp-oauth/callback with the cookie: hand the address to the waiting sign-in (see mcpsignin.ts) */
async function finishSignIn(res: http.ServerResponse, url: URL, submit: ((callbackUrl: string) => Promise<string>) | undefined) {
  url.searchParams.delete(reloadParam);
  if (url.searchParams.has("error"))
    return sendPage(res, 400, "Sign-in failed", `The provider says: ${url.searchParams.get("error_description") || url.searchParams.get("error")}. Close this tab and try again from /mcp.`);
  if (!submit)
    return sendText(res, 404, "Not found");
  try {
    const server = await submit(url.href);
    sendPage(res, 200, `Signed in to ${server}`, "You can close this tab and go back to Hooivork.");
  } catch (e) {
    sendPage(res, 400, "Sign-in failed", `${(e as Error).message} Close this tab.`);
  }
}

/** Serves the built UI in `clientDir`. The browser has to ask every time whether the page changed: without a
    cache-control it guesses how long it may keep it (from its age), and shows the old UI for hours after an update. The
    files in assets/ have a hash of their contents in their name, so those never change */
export function createUIHandler(clientDir: string): (req: http.IncomingMessage, res: http.ServerResponse) => void {
  const serveStatic = sirv(clientDir, { single: true, etag: true });
  return (req, res) => {
    //Not with sirv's setHeaders: it isn't called for a 304
    res.setHeader("cache-control", req.url?.startsWith("/assets/") ? "private, max-age=31536000, immutable" : "no-cache");
    serveStatic(req, res, () => {
      res.setHeader("cache-control", "no-store");
      sendText(res, 404, "Not found");
    });
  };
}

export interface RequestHandlerOptions {
  auth: Auth;
  /** The API calls, by name (see api.ts) */
  api: Record<string, (params: unknown) => Promise<unknown>>;
  /** Hand the address an MCP server's sign-in returned to to the sign-in waiting for it (McpSignIns.submitCallback).
      Resolves with the server's name */
  mcpSignInCallback?: (callbackUrl: string) => Promise<string>;
  /** Everything else, once the request passed the access control: the UI */
  fallback: (req: http.IncomingMessage, res: http.ServerResponse) => void;
}

export function createRequestHandler({ auth, api, mcpSignInCallback, fallback }: RequestHandlerOptions): http.RequestListener {
  return (req, res) => {
    //Nothing may frame Hooivork: not to click things in it unseen, and a page shown with show_page (which gets
    //allow-same-origin) may never be Hooivork itself, also not by redirecting there
    res.setHeader("content-security-policy", "frame-ancestors 'none'");
    res.setHeader("x-frame-options", "DENY");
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
      if (!auth.hasValidCookie(req)) {
        if (req.method === "GET" && url.pathname === callbackPath)
          return sendCallbackReload(res, url);
        return sendText(res, 401, "Not logged in. Open the URL that Hooivork printed when it started (it contains the access token).");
      }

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

      if (url.pathname === callbackPath) {
        if (req.method !== "GET")
          return sendText(res, 405, "Method not allowed");
        return await finishSignIn(res, url, mcpSignInCallback);
      }

      const log = parseChatLogPath(url.pathname);
      if (log) {
        if (req.method !== "GET")
          return sendText(res, 405, "Method not allowed");
        return await sendChatLog(res, log.workspaceId, log.convId);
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
