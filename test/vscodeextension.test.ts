/* The VS Code extension's parts that don't need VS Code: finding the backend, relaying to it past the real access
   control (auth.ts), and finding the workspace of a window */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import { WebSocketServer } from "ws";
import { Auth } from "../src/server/auth.ts";
import { callBackend, connectBackend, findBackend, getHomeDir } from "../vscode-extension/src/backend.ts";
import { matchWorkspaces, workspaceIdFromWorkspaceFile } from "../vscode-extension/src/workspace.ts";
import { isFromExtension } from "../src/shared/webview.ts";

const token = "x".repeat(40);
let home: string;
let server: Server;
let port: number;

before(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "hooivork-vscode-"));
  server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  const auth = new Auth(token, "127.0.0.1", port);
  //Like main.ts: the API and the WebSocket, both behind the access control
  server.on("request", (req, res) => {
    if (!auth.isOurs(req) || !auth.hasValidCookie(req)) {
      res.writeHead(401).end("Not logged in");
      return;
    }
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ result: { method: req.url, params: JSON.parse(body) } }));
    });
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    if (!auth.isOurs(req) || !auth.hasValidCookie(req)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => ws.on("message", data => ws.send(`echo ${String(data)}`)));
  });
});

after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(home, { recursive: true, force: true });
});

test("getHomeDir: the setting, else $HOOIVORK_HOME, else ~/.hooivork", () => {
  assert.equal(getHomeDir("~/elsewhere"), path.join(os.homedir(), "elsewhere"));
  const saved = process.env.HOOIVORK_HOME;
  try {
    process.env.HOOIVORK_HOME = "/tmp/hv";
    assert.equal(getHomeDir(""), "/tmp/hv");
    delete process.env.HOOIVORK_HOME;
    assert.equal(getHomeDir(), path.join(os.homedir(), ".hooivork"));
  } finally {
    if (saved === undefined)
      delete process.env.HOOIVORK_HOME;
    else
      process.env.HOOIVORK_HOME = saved;
  }
});

test("findBackend needs the token, and takes the port from config.yml", async () => {
  await assert.rejects(findBackend(home), /hasn't run/);
  await writeFile(path.join(home, "token"), token + "\n");
  assert.deepEqual(await findBackend(home), { origin: "http://127.0.0.1:7775", cookie: `hooivork_token_7775=${token}` });
  await writeFile(path.join(home, "config.yml"), `port: ${port}\nhost: 0.0.0.0\n`);
  assert.deepEqual(await findBackend(home), { origin: `http://127.0.0.1:${port}`, cookie: `hooivork_token_${port}=${token}` });
});

test("callBackend passes the access control", async () => {
  const backend = await findBackend(home);
  assert.deepEqual(await callBackend(backend, "listWorkspaces", '{"a":1}'), { status: 200, body: { result: { method: "/api/listWorkspaces", params: { a: 1 } } } });
  assert.equal((await callBackend({ ...backend, cookie: "hooivork_token_1=wrong" }, "listWorkspaces", "null")).status, 401);
  assert.equal((await callBackend(backend, "../token", "null")).status, 400);
  assert.equal((await callBackend({ ...backend, origin: "http://127.0.0.1:1" }, "listWorkspaces", "null")).status, 0);
});

test("callBackend gives up on a backend that doesn't answer", async () => {
  //Accepts the connection, never answers
  const silent = createServer(() => undefined);
  await new Promise<void>(resolve => silent.listen(0, "127.0.0.1", resolve));
  try {
    const origin = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
    const response = await callBackend({ origin, cookie: "" }, "getChat", "null", 200);
    assert.deepEqual(response, { status: 0, body: { error: "Hooivork didn't answer getChat in time" } });
  } finally {
    silent.closeAllConnections();
    silent.close();
  }
});

test("connectBackend passes the access control", async () => {
  const backend = await findBackend(home);
  const echoed = await new Promise<string>((resolve, reject) => {
    const socket = connectBackend(backend, {
      onOpen: () => socket.send("hello"),
      onMessage: data => {
        socket.close();
        resolve(data);
      },
      onClose: () => reject(new Error("closed"))
    });
  });
  assert.equal(echoed, "echo hello");

  //A wrong token: closed, once
  let closes = 0;
  await new Promise<void>(resolve => connectBackend({ ...backend, cookie: "hooivork_token_1=wrong" }, {
    onOpen: () => assert.fail("opened"),
    onMessage: () => assert.fail("message"),
    onClose: () => {
      closes++;
      resolve();
    }
  }));
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(closes, 1);
});

test("workspaceIdFromWorkspaceFile recognises the files of the VS Code plugin", () => {
  const id = "0b9c1f3e-1d2a-4c5b-8e7f-123456789abc";
  assert.equal(workspaceIdFromWorkspaceFile(`/h/workspaces/${id}/vscode/fix-it.code-workspace`, "/h"), id);
  assert.equal(workspaceIdFromWorkspaceFile(`/h/workspaces/${id}/other/fix-it.code-workspace`, "/h"), null);
  assert.equal(workspaceIdFromWorkspaceFile(`/h/workspaces/not-an-id/vscode/fix-it.code-workspace`, "/h"), null);
  assert.equal(workspaceIdFromWorkspaceFile(`/elsewhere/${id}/vscode/fix-it.code-workspace`, "/h"), null);
});

test("matchWorkspaces: the same folders first, else the primary folder", () => {
  const a = { id: "a", title: "A", folders: ["/p/one", "/p/two"] };
  const b = { id: "b", title: "B", folders: ["/p/one"] };
  const c = { id: "c", title: "C", folders: ["", "/p/three"] };
  assert.deepEqual(matchWorkspaces([a, b, c], ["/p/one/"]).map(t => t.id), ["b"]);
  assert.deepEqual(matchWorkspaces([a, b, c], ["/p/two", "/p/one"]).map(t => t.id), ["a"]);
  assert.deepEqual(matchWorkspaces([a, b, c], ["/p/one", "/p/other"]).map(t => t.id), ["a", "b"]);
  assert.deepEqual(matchWorkspaces([a, b, c], ["/p/three"]).map(t => t.id), ["c"]);
  assert.deepEqual(matchWorkspaces([a, b, c], []).map(t => t.id), []);
});

test("the extension has Hooivork's version (npm version keeps them the same, see scripts/syncversion.ts)", () => {
  const read = (file: string) => (JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")) as { version: string }).version;
  assert.equal(read("../vscode-extension/package.json"), read("../package.json"));
});

test("the webview installs its transport before anything can open the socket", () => {
  //socket.ts connects as soon as it is loaded, and ES modules run their imports first: a module that talks to the
  //backend, imported (also indirectly) by vscode/transport.ts, would connect with the browser's transport, which can't
  //reach the backend from the webview (the view stays "Disconnected")
  const source = readFileSync(new URL("../src/client/vscode/transport.ts", import.meta.url), "utf8");
  const imports = [...source.matchAll(/^import\s+(?!type\s)[^;]*?from\s+"([^"]+)"|^import\s+"([^"]+)"/gm)].map(m => m[1] ?? m[2]);
  assert.deepEqual(imports.sort(), ["../../shared/webview.ts", "../transport.ts"]);
  //which import nothing themselves
  for (const file of ["../src/client/transport.ts", "../src/shared/webview.ts"])
    assert.deepEqual([...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/^import\s+(?!type\s)/gm)], [], file);
  //and the entry point imports it first
  const main = readFileSync(new URL("../src/client/vscode/main.tsx", import.meta.url), "utf8");
  assert.match(main, /^import\s[^;]*;/m);
  assert.equal(main.match(/^import\s+[^;]*;/m)![0], 'import "./transport.ts";');
});

test("the webview takes only the extension's messages for the extension's", () => {
  const host = {}, child = {}, framed = {};
  //The page's window: its child frames by index, as in a browser
  const page: { origin: string; length: number; [index: number]: unknown } = { origin: "vscode-webview://abc", length: 1, 0: child };
  //VS Code's webview host posts with its own origin, which is the page's
  assert.equal(isFromExtension({ source: host, origin: "vscode-webview://abc" }, page), true);
  //A page framed in the chat posts with its own origin
  assert.equal(isFromExtension({ source: framed, origin: "https://example.com" }, page), false);
  assert.equal(isFromExtension({ source: child, origin: "https://example.com" }, page), false);
  //A frame in the page with the page's origin (eg. about:blank), the page itself, or no window at all
  assert.equal(isFromExtension({ source: child, origin: "vscode-webview://abc" }, page), false);
  assert.equal(isFromExtension({ source: page, origin: "vscode-webview://abc" }, page), false);
  assert.equal(isFromExtension({ source: null, origin: "vscode-webview://abc" }, page), false);
});
