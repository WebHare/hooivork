/* The connection to the Hooivork backend, from the extension host (Node). It finds the backend through Hooivork's
   data folder: the port in config.yml and the access token in token. Requests go to the backend's own address with
   the token as its cookie, so to the backend they look like the browser's (see "Access control" in
   doc/architecture.md). No VS Code API here, so this can be tested with plain Node */

import { readFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import WebSocket from "ws";
import * as YAML from "yaml";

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

/** POST /api/<method>. Status 0: the backend couldn't be reached, the body is `{ error }` */
export async function callBackend(backend: BackendAddress, method: string, body: string): Promise<{ status: number; body: unknown }> {
  //The method becomes part of the URL: only a plain name
  if (!/^[A-Za-z0-9_]+$/.test(method))
    return { status: 400, body: { error: `Invalid API call '${method}'` } };
  let response: Response;
  try {
    response = await fetch(`${backend.origin}/api/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: backend.cookie },
      body
    });
  } catch (e) {
    return { status: 0, body: { error: `Hooivork isn't reachable at ${backend.origin}. Is it running? (${(e as Error).message})` } };
  }
  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    //not JSON
  }
  return { status: response.status, body: parsed };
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
