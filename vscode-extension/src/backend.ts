/* The connection to the Hooivork backend, from the extension host (Node). It finds the backend through Hooivork's
   data folder: the port in config.yml and the access token in token. Requests go to the backend's own address with
   the token as its cookie, so to the backend they look like the browser's (see "Access control" in
   doc/architecture.md). No VS Code API here, so this can be tested with plain Node */

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import WebSocket from "ws";
import * as YAML from "yaml";
import { chatLogPath, fileNameOfAttachment } from "../../src/shared/chatlog.ts";
import { conversationHash, parseConversationHash, type ConversationLink } from "../../src/shared/links.ts";
import { compareExtension, webviewProtocol, type ExtensionBuild, type ExtensionStatus } from "../../src/shared/webview.ts";

/** The default port of the backend, as in src/server/config.ts */
const defaultPort = 7775;

/** Hooivork's data folder: `configured` (a setting), else $HOOIVORK_HOME, else ~/.hooivork */
export function getHomeDir(configured?: string) {
  const dir = configured || process.env.HOOIVORK_HOME || path.join(os.homedir(), ".hooivork");
  return path.resolve(dir.replace(/^~(?=\/|$)/, os.homedir()));
}

export interface BackendAddress {
  /** eg. http://127.0.0.1:7775 */
  origin: string;
  cookie: string;
}

/** The URL that opens a workspace or conversation of the backend in the browser, logged in: like the URL Hooivork
    prints at startup it carries the access token, which the backend puts in a cookie, and the hash survives its
    redirect. Made from the ids alone, never from a URL from the webview. null if they aren't valid ids */
export function browserUrl(backend: BackendAddress, link: ConversationLink): string | null {
  const hash = conversationHash(link);
  const parsed = parseConversationHash(hash);
  if (!parsed || parsed.workspaceId !== link.workspaceId || parsed.convId !== link.convId)
    return null;
  const token = backend.cookie.slice(backend.cookie.indexOf("=") + 1);
  return `${backend.origin}/?token=${encodeURIComponent(token)}${hash}`;
}

/** Where the backend listens and how to log in, from the data folder. Throws if Hooivork never ran there */
export async function findBackend(homeDir: string): Promise<BackendAddress> {
  let config: { port?: unknown; host?: unknown } = {};
  try {
    config = (YAML.parse(await readFile(path.join(homeDir, "config.yml"), "utf8")) ?? {}) as typeof config;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error(`Cannot read ${path.join(homeDir, "config.yml")}: ${(e as Error).message}`);
  }
  const port = Number(config.port) || defaultPort;
  //Listening on every address (or not configured): use the loopback address, which the backend always accepts
  let host = typeof config.host === "string" && config.host && !["0.0.0.0", "::"].includes(config.host) ? config.host : "127.0.0.1";
  if (host.includes(":"))
    host = `[${host}]`;

  let token: string;
  try {
    token = (await readFile(path.join(homeDir, "token"), "utf8")).trim();
  } catch {
    throw new Error(`Hooivork hasn't run with data folder ${homeDir} yet (no access token). Start it first`);
  }
  return { origin: `http://${host}:${port}`, cookie: `hooivork_token_${port}=${token}` };
}

/** How long callBackend waits for the backend's answer by default. A call that never ends would leave the webview
    waiting for its result forever (eg. a chat that stops showing new messages) */
export const callTimeoutMs = 2 * 60_000;

/** POST /api/<method>. Status 0: the backend couldn't be reached or didn't answer in time, the body is `{ error }` */
export async function callBackend(backend: BackendAddress, method: string, body: string, timeoutMs = callTimeoutMs): Promise<{ status: number; body: unknown }> {
  //The method becomes part of the URL: only a plain name
  if (!/^[A-Za-z0-9_]+$/.test(method))
    return { status: 400, body: { error: `Invalid API call '${method}'` } };
  let response: Response;
  try {
    response = await fetch(`${backend.origin}/api/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: backend.cookie },
      body,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (e) {
    if ((e as Error).name === "TimeoutError")
      return { status: 0, body: { error: `Hooivork didn't answer ${method} in time` } };
    return { status: 0, body: { error: `Hooivork isn't reachable at ${backend.origin}. Is it running? (${(e as Error).message})` } };
  }
  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch (e) {
    //not JSON, or the body didn't arrive in time
    if ((e as Error).name === "TimeoutError")
      return { status: 0, body: { error: `Hooivork didn't answer ${method} in time` } };
  }
  return { status: response.status, body: parsed };
}

/** The HTML log of a conversation (GET /conversation-log/…, see shared/chatlog.ts), with the file name the backend
    suggests. Only from ids, which must be valid. Throws with a message for the user, eg. when it has no log yet */
export async function fetchChatLog(backend: BackendAddress, workspaceId: string, convId: string, timeoutMs = callTimeoutMs): Promise<{ fileName: string; html: Uint8Array }> {
  const parsed = convId ? parseConversationHash(conversationHash({ workspaceId, convId })) : null;
  if (!parsed || parsed.workspaceId !== workspaceId || parsed.convId !== convId)
    throw new Error("Invalid workspace or conversation id");
  let response: Response;
  try {
    response = await fetch(backend.origin + chatLogPath(workspaceId, convId), { headers: { cookie: backend.cookie }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`Hooivork isn't reachable at ${backend.origin}. Is it running? (${(e as Error).message})`);
  }
  if (!response.ok)
    throw new Error((await response.text().catch(() => "")) || `Cannot download the log (${response.status})`);
  return {
    fileName: fileNameOfAttachment(response.headers.get("content-disposition")) || `${convId}.html`,
    html: new Uint8Array(await response.arrayBuffer())
  };
}

export interface SocketHandlers {
  onOpen(): void;
  onMessage(data: string): void;
  /** Called once, when the connection is gone or couldn't be made */
  onClose(): void;
}

/** Open the backend's WebSocket (/ws) */
export function connectBackend(backend: BackendAddress, handlers: SocketHandlers) {
  const ws = new WebSocket(`${backend.origin.replace(/^http/, "ws")}/ws`, { headers: { cookie: backend.cookie } });
  let closed = false;
  const close = () => {
    if (!closed) {
      closed = true;
      handlers.onClose();
    }
  };
  ws.on("open", () => handlers.onOpen());
  ws.on("message", data => handlers.onMessage(String(data)));
  ws.on("close", close);
  ws.on("error", close);
  return {
    send(data: string) {
      if (ws.readyState === WebSocket.OPEN)
        ws.send(data);
    },
    close() {
      closed = true;
      ws.close();
    }
  };
}

/** The extension's own build, from dist/build.json in `extensionDir` (stamped by npm run build:vscode). Without it
    (eg. an extension in development that was bundled by hand) only the version and protocol are known */
export function readOwnBuild(extensionDir: string, version: string): ExtensionBuild {
  let buildId = "";
  try {
    buildId = String((JSON.parse(readFileSync(path.join(extensionDir, "dist", "build.json"), "utf8")) as { buildId?: unknown }).buildId ?? "");
  } catch {
    //not stamped
  }
  return { version, buildId, protocol: webviewProtocol };
}

/** How the extension (`own`) compares with the build the backend expects. null when it is up to date, or when that
    can't be told: the backend can't be reached, or it is from before getExtensionInfo */
export async function checkExtension(backend: BackendAddress, own: ExtensionBuild): Promise<ExtensionStatus | null> {
  const response = await callBackend(backend, "getExtensionInfo", "null", 30_000);
  const expected = (response.body as { result?: Partial<ExtensionBuild> } | null)?.result;
  if (response.status !== 200 || !expected || typeof expected.version !== "string")
    return null;
  return compareExtension(own, { version: expected.version, buildId: String(expected.buildId ?? ""), protocol: Number(expected.protocol) || 0 });
}
