/* Tests for downloading a conversation's log: GET /conversation-log/<workspace id>/<conversation id> (server/http.ts),
   behind the access control, and fetching it from the VS Code extension. They run against a temporary data folder */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }));

const config = await import("../src/server/config.ts");
const state = await import("../src/server/state.ts");
const { Auth } = await import("../src/server/auth.ts");
const { createRequestHandler } = await import("../src/server/http.ts");
const { getChatLogFileName } = await import("../src/server/chatlog.ts");
const { attachmentHeader, chatLogPath, fileNameOfAttachment } = await import("../src/shared/chatlog.ts");
const { fetchChatLog } = await import("../vscode-extension/src/backend.ts");

const token = "t".repeat(40);
const workspaceId = "0b6f3d0e-1c2a-4b5c-8d9e-0f1a2b3c4d5e";
const html = "<!doctype html><title>Log</title><p>Hello</p>\n";
let server: Server;
let port = 0;
let cookie = "";

function conversation(id: string, name: string, type?: "terminal") {
  return { id, name, sessionId: "", prompt: "", started: new Date().toISOString(), startFolder: home, cwd: home, ...type ? { type } : {} };
}

before(async () => {
  await config.ensureHomeDir();
  await state.updateState(s => {
    s.workspaces.push({
      id: workspaceId, title: "Test", started: "", updated: "", folders: [],
      conversations: [conversation("withlog", "Fix the \"login\" page: ünïcode/stuff"), conversation("nolog", "Nothing yet"), conversation("shell", "bash", "terminal")]
    });
  });
  await mkdir(path.dirname(config.getConversationLogPath(workspaceId, "withlog")), { recursive: true });
  await writeFile(config.getConversationLogPath(workspaceId, "withlog"), html);

  //The port must be known before Auth, which only accepts Host headers with it
  server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  const auth = new Auth(token, "127.0.0.1", port);
  cookie = `hooivork_token_${port}=${token}`;
  server.on("request", createRequestHandler({ auth, api: {}, fallback: (_req, res) => res.writeHead(404).end() }));
});
after(() => server?.close());

function get(urlPath: string, headers: Record<string, string> = { cookie }, method = "GET") {
  return fetch(`http://127.0.0.1:${port}${urlPath}`, { method, headers });
}

test("the log is served as an attachment named after the conversation", async () => {
  const response = await get(chatLogPath(workspaceId, "withlog"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
  const disposition = response.headers.get("content-disposition")!;
  assert.match(disposition, /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
  assert.equal(fileNameOfAttachment(disposition), "Fix the login page ünïcode stuff.html");
  assert.equal(await response.text(), html);
});

test("the file name of a log", () => {
  assert.equal(getChatLogFileName("Fix the \"login\" page: a/b", "abc"), "Fix the login page a b.html");
  assert.equal(getChatLogFileName("  ..//  ", "abc"), "abc.html", "nothing left: the conversation id");
  assert.equal(getChatLogFileName("", "abc"), "abc.html");
  assert.equal(getChatLogFileName("x".repeat(300), "abc"), "x".repeat(100) + ".html");
  for (const name of ["plain.html", "ünïcode — dash.html", "it's (really) *this*.html"])
    assert.equal(fileNameOfAttachment(attachmentHeader(name)), name);
  assert.doesNotMatch(attachmentHeader("it's (really) *this*.html").split("filename*=UTF-8''")[1], /['()*]/, "RFC 5987: encoded");
  assert.equal(fileNameOfAttachment(null), "");
});

test("the log needs the access token, and a request of our own", async () => {
  assert.equal((await get(chatLogPath(workspaceId, "withlog"), {})).status, 401);
  assert.equal((await get(chatLogPath(workspaceId, "withlog"), { cookie: `hooivork_token_${port}=${"x".repeat(40)}` })).status, 401);
  assert.equal((await get(chatLogPath(workspaceId, "withlog"), { cookie, origin: "http://evil.example" })).status, 403);
});

test("invalid ids are refused, a missing log is not found", async () => {
  assert.equal((await get(chatLogPath("not-a-workspace", "withlog"))).status, 400);
  assert.equal((await get(chatLogPath(workspaceId, "../../token"))).status, 400);
  assert.equal((await get(`/conversation-log/${workspaceId}/withlog/extra`)).status, 404, "not a log path: on to the UI");
  assert.equal((await get(chatLogPath(workspaceId, "nolog"))).status, 404, "no turn has ended yet");
  assert.match(await (await get(chatLogPath(workspaceId, "nolog"))).text(), /no log yet/);
  assert.equal((await get(chatLogPath(workspaceId, "shell"))).status, 404, "a terminal has no log");
  assert.equal((await get(chatLogPath(workspaceId, "unknown"))).status, 404, "not a conversation of this workspace");
  assert.equal((await get(chatLogPath("11111111-2222-3333-4444-555555555555", "withlog"))).status, 404, "another workspace");
  assert.equal((await get(chatLogPath(workspaceId, "withlog"), { cookie }, "POST")).status, 405);
});

test("the VS Code extension fetches the log by its ids", async () => {
  const backend = { origin: `http://127.0.0.1:${port}`, cookie };
  const log = await fetchChatLog(backend, workspaceId, "withlog");
  assert.equal(log.fileName, getChatLogFileName("Fix the \"login\" page: ünïcode/stuff", "withlog"));
  assert.equal(Buffer.from(log.html).toString("utf8"), html);
  await assert.rejects(fetchChatLog(backend, workspaceId, "nolog"), /no log yet/);
  await assert.rejects(fetchChatLog(backend, "../x", "withlog"), /Invalid/);
  await assert.rejects(fetchChatLog(backend, workspaceId, ""), /Invalid/);
});

test("nothing may frame Hooivork: every response says so, also refusals and the UI", async () => {
  for (const response of [await get(chatLogPath(workspaceId, "withlog")), await get("/", {}), await get("/some/page")]) {
    assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'none'");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
  }
});
