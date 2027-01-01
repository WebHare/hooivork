/* The backend's HTTP requests: the access control (auth.ts) for every one of them, the pairing of a device (/pair,
   the only thing served without a session, next to an empty page that loads itself again, see devices.ts and
   sendReload), then the API (POST /api/<call>),
   the download of a conversation's log (GET /conversation-log/…), the page an MCP server's sign-in returns to
   (GET /mcp-oauth/callback) and the UI (`fallback`: Vite or the built files). The WebSocket's upgrade requests are
   in main.ts */

import type * as http from "node:http";
import sirv from "sirv";
import { getSession, type Auth } from "./auth.ts";
import type { Devices } from "./devices.ts";
import { pairingPath } from "../shared/devices.ts";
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

/** What a device may send while it pairs: it has no session yet, so no more than its code or secret needs */
const maxPairingBodySize = 1024;
/** How long a device's question for the answer to its pairing request is kept waiting, before it asks again */
const pairingWaitMs = 25_000;

async function readBody(req: http.IncomingMessage, maxSize = maxBodySize): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxSize)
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

/** Added to the address when a page loads itself again (sendReload), so it does that only once */
const reloadParam = "hooivork_reload";

/** For a page that is opened without a session. The cookies are SameSite=Strict, so the browser leaves them out when
    another site or app opened the page (eg. the provider of an MCP server's sign-in), and Safari goes on doing that
    when such a tab is refreshed. This page has nothing in it and does nothing but load the same address again: from
    our own page that is a same-site request, which has the cookie if there is one, and passes the access control
    like any other. Returns false when that was done already */
function sendReload(res: http.ServerResponse, url: URL, title: string, body: string): boolean {
  if (url.searchParams.has(reloadParam))
    return false;
  sendPage(res, 200, title, body,
    `const u=new URL(location.href);u.searchParams.set(${JSON.stringify(reloadParam)},"1");location.replace(u.href);`);
  return true;
}

/** Does the browser open this address as a page, rather than that a script, an image, … asks for it? Not by
    Sec-Fetch-Mode: browsers only send that to https and localhost, not to an extra listener */
function isPageRequest(req: http.IncomingMessage, url: URL) {
  return req.method === "GET" && !url.pathname.startsWith("/api/") && (req.headers.accept ?? "").includes("text/html");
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

/** What the pairing page does: hand in the code of its address (the fragment, which it takes out of the address bar
    first), show the number of the pairing request, and wait for the answer. Once allowed, the answer came with the
    session cookie, and Hooivork itself loads */
const pairingScript = `
const text = document.getElementById("text"), number = document.getElementById("number");
function show(message, digits) { text.textContent = message; number.textContent = digits || ""; }
async function post(path, body) {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
(async () => {
  const code = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  if (!code)
    return show("Open this page by scanning the QR code that Hooivork shows: Settings, Remote access, Add device.");
  const redeemed = await post("/pair/redeem", { code });
  if (redeemed.status !== 200)
    return show(redeemed.data.error || "Pairing failed.");
  const { request, secret } = redeemed.data;
  show("Hooivork shows this number on your computer. If it is the same, choose Allow there.", redeemed.data.number);
  for (;;) {
    const { data } = await post("/pair/wait", { request, secret });
    if (data.state === "pending")
      continue;
    if (data.state === "allowed")
      return location.replace("/");
    return show(data.state === "denied" ? "Pairing was denied on your computer." : "Nobody answered in time. Show a new QR code in Hooivork and scan that.");
  }
})().catch(() => show("Cannot reach Hooivork. Show a new QR code in Hooivork and scan that."));`;

/** GET /pair: the page a device opens to pair (see devices.ts). It has nothing of Hooivork in it */
function sendPairingPage(res: http.ServerResponse) {
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff"
  });
  res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pair with Hooivork</title><style>body{font:17px system-ui,sans-serif;margin:2em;color-scheme:light dark;text-align:center}#number{font-size:72px;font-weight:700;letter-spacing:.12em;margin:.4em 0}</style></head><body><h1>Pair with Hooivork</h1><div id="number"></div><p id="text">Connecting…</p><script>${pairingScript}</script></body></html>`);
}

/** The pairing of a device, which has no session yet: the page, handing in the pairing code, and waiting for the
    answer to the pairing request (see devices.ts). Returns false when the request isn't one of these */
async function handlePairing(req: http.IncomingMessage, res: http.ServerResponse, url: URL, auth: Auth, devices: Devices): Promise<boolean> {
  if (url.pathname === pairingPath) {
    if (req.method !== "GET")
      sendText(res, 405, "Method not allowed");
    else
      sendPairingPage(res);
    return true;
  }
  if (url.pathname !== `${pairingPath}/redeem` && url.pathname !== `${pairingPath}/wait`)
    return false;
  if (req.method !== "POST") {
    sendText(res, 405, "Method not allowed");
    return true;
  }
  let body: { code?: unknown; request?: unknown; secret?: unknown };
  try {
    body = (await readBody(req, maxPairingBodySize) ?? {}) as typeof body;
  } catch {
    sendJSON(res, 400, { error: "Invalid request" });
    return true;
  }
  if (url.pathname === `${pairingPath}/redeem`) {
    try {
      sendJSON(res, 200, devices.redeem(body?.code, { userAgent: req.headers["user-agent"], address: req.socket.remoteAddress }));
    } catch (e) {
      sendJSON(res, 403, { error: (e as Error).message });
    }
    return true;
  }
  const answer = await devices.collect(body?.request, body?.secret, pairingWaitMs);
  if (answer.state === "allowed") {
    res.setHeader("set-cookie", auth.getDeviceCookieHeader(answer.session));
    sendJSON(res, 200, { state: "allowed" });
  } else
    sendJSON(res, 200, answer);
  return true;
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
  /** The paired devices: their sessions are accepted next to the access token, and new ones can pair. Not in most
      tests */
  devices?: Devices;
  /** The API calls that a paired device may not do: only a browser with the access token (see api.ts) */
  localOnlyCalls?: ReadonlySet<string>;
  /** Everything else, once the request passed the access control: the UI */
  fallback: (req: http.IncomingMessage, res: http.ServerResponse) => void;
}

export function createRequestHandler({ auth, api, mcpSignInCallback, devices, localOnlyCalls, fallback }: RequestHandlerOptions): http.RequestListener {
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
      //A device that pairs has no session yet
      if (devices && await handlePairing(req, res, url, auth, devices))
        return;
      const session = await getSession(auth, devices, req);
      if (!session) {
        if (req.method === "GET" && url.pathname === callbackPath) {
          if (!sendReload(res, url, "Signing in…", "Handing the sign-in to Hooivork…"))
            sendText(res, 401, "Not logged in. Open the URL that Hooivork printed when it started (it contains the access token), then sign in again.");
          return;
        }
        if (isPageRequest(req, url) && sendReload(res, url, "Hooivork", "Opening Hooivork…"))
          return;
        return sendText(res, 401, "Not logged in. If this browser was logged in or paired before, first try the address in a new tab. Otherwise open the URL that Hooivork printed when it started (it contains the access token), or pair this device: Settings, Remote access, Add device.");
      }
      //The page loaded itself again and now has its session: get the marker out of the address bar. One slash at the
      //start: with two the browser would take what follows for a host
      if (url.searchParams.has(reloadParam) && url.pathname !== callbackPath && isPageRequest(req, url)) {
        url.searchParams.delete(reloadParam);
        res.writeHead(302, { location: url.pathname.replace(/^\/+/, "/") + url.search, "cache-control": "no-store" });
        return res.end();
      }

      if (url.pathname.startsWith("/api/")) {
        const method = url.pathname.slice(5);
        if (req.method !== "POST" || !Object.hasOwn(api, method))
          return sendJSON(res, 404, { error: `No such API call '${method}'` });
        if (session.kind === "device" && localOnlyCalls?.has(method))
          return sendJSON(res, 403, { error: "This can only be done on the computer that Hooivork runs on" });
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
