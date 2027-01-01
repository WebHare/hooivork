/* Tests for paired devices (server/devices.ts): pairing with a code and a number, the session a device gets, what it
   may not do, and taking its access away. Over the real request handler (server/http.ts), against a temporary data
   folder */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, get, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import type { ServerMessage } from "../src/shared/protocol.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }));

const config = await import("../src/server/config.ts");
const { Auth } = await import("../src/server/auth.ts");
const { Devices, describeUserAgent } = await import("../src/server/devices.ts");
const { createRequestHandler } = await import("../src/server/http.ts");
const { createAPI, localOnlyCalls } = await import("../src/server/api.ts");
const { PushServer } = await import("../src/server/push.ts");

const token = "t".repeat(40);
const iPhone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const devices = new Devices;
//Only what the push server and these API calls use
const services = { conversations: new EventEmitter, devices } as unknown as Parameters<typeof createAPI>[0];
const push = new PushServer(services);
let server: Server;
let port = 0;
let localCookie = "";

before(async () => {
  await config.ensureHomeDir();
  //The port must be known before Auth, which only accepts Host headers with it
  server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  localCookie = `hooivork_token_${port}=${token}`;
  server.on("request", createRequestHandler({
    auth: new Auth(token, "127.0.0.1", port),
    api: createAPI(services) as Record<string, (params: unknown) => Promise<unknown>>,
    devices,
    localOnlyCalls,
    fallback: (_req, res) => res.writeHead(200).end("the UI")
  }));
});
after(() => {
  devices.close();
  server?.close();
});

function request(urlPath: string, options: { cookie?: string; body?: unknown; method?: string } = {}) {
  return fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: { "user-agent": iPhone, ...(options.cookie ? { cookie: options.cookie } : {}), ...(options.body === undefined ? {} : { "content-type": "application/json" }) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
}

async function call<T>(method: string, cookie: string, params: unknown = {}): Promise<{ status: number; result: T }> {
  const response = await request(`/api/${method}`, { cookie, body: params });
  return { status: response.status, result: (await response.json() as { result: T }).result };
}

/** Hand in a new pairing code as a device would. Returns the pairing request */
async function redeem() {
  const { code } = devices.startPairing();
  const response = await request("/pair/redeem", { body: { code } });
  assert.equal(response.status, 200);
  return { code, ...(await response.json() as { request: string; secret: string; number: string }) };
}

/** Pair a device. Returns its session cookie */
async function pair() {
  const { request: id, secret } = await redeem();
  assert.ok(devices.answer(id, true));
  const response = await request("/pair/wait", { body: { request: id, secret } });
  assert.deepEqual(await response.json(), { state: "allowed" });
  return response.headers.get("set-cookie")!.split(";")[0];
}

/** A browser's WebSocket, as far as the push server uses it */
class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  sent: ServerMessage[] = [];
  send(data: string) {
    this.sent.push(JSON.parse(data) as ServerMessage);
  }
  terminate() {
    this.readyState = 3;
    this.emit("close");
  }
}

test("what a device is, from its User-Agent", () => {
  assert.equal(describeUserAgent(iPhone), "iPhone (Safari)");
  assert.equal(describeUserAgent("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36"), "Android (Chrome)");
  assert.equal(describeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 Edg/126.0"), "Windows (Edge)");
  assert.equal(describeUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:127.0) Gecko/20100101 Firefox/127.0"), "Mac (Firefox)");
  assert.equal(describeUserAgent(undefined), "Unknown device");
});

test("without a session only the pairing page is served", async () => {
  assert.equal((await request("/")).status, 401);
  assert.equal((await request("/api/listDevices", { body: {} })).status, 401);
  const page = await request("/pair");
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.match(await page.text(), /Pair with Hooivork/);
  assert.equal((await request("/pair", { method: "POST" })).status, 405);
  assert.equal((await request("/pair/redeem")).status, 405);
  assert.equal((await request("/pair/other")).status, 401);
  //Not from a page of another site, like everything else
  const foreign = await fetch(`http://127.0.0.1:${port}/pair/redeem`, { method: "POST", headers: { origin: "https://evil.example" }, body: "{}" });
  assert.equal(foreign.status, 403);
});

test("a page opened without the cookie loads itself again once, and then needs a session", async () => {
  const open = (urlPath: string, headers: Record<string, string> = {}, method = "GET") =>
    fetch(`http://127.0.0.1:${port}${urlPath}`, { method, headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8", ...headers }, redirect: "manual" });

  const first = await open("/?secret=x");
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  const page = await first.text();
  assert.match(page, /location\.replace/);
  assert.doesNotMatch(page, /the UI|secret/, "nothing of Hooivork or the request");
  assert.equal((await open("/", { cookie: `hooivork_device_${port}=${"0".repeat(16)}.x` })).status, 200, "a session that isn't valid is none");

  const again = await open("/?hooivork_reload=1");
  assert.equal(again.status, 401, "only once");
  assert.match(await again.text(), /new tab/);

  const loggedIn = await open("/?a=1&hooivork_reload=1", { cookie: localCookie });
  assert.equal(loggedIn.status, 302);
  assert.equal(loggedIn.headers.get("location"), "/?a=1", "without the marker");
  assert.equal(await (await open("/?a=1", { cookie: localCookie })).text(), "the UI");
  //Not with fetch, which cleans up the path
  const location = await new Promise<string | undefined>((resolve, reject) => {
    get({ host: "127.0.0.1", port, path: "/.//evil.example.com?hooivork_reload=1", headers: { accept: "text/html", cookie: localCookie } },
      res => { res.resume(); resolve(res.headers.location); }).on("error", reject);
  });
  assert.equal(location, "/evil.example.com", "never to another host");

  assert.equal((await open("/api/listDevices")).status, 401, "not for the API");
  assert.equal((await open("/", {}, "POST")).status, 401);
  assert.equal((await open("/", { accept: "*/*" })).status, 401, "not for what a page loads");
  assert.equal((await open("/", { origin: "https://evil.example.com" })).status, 403, "the access control comes first");
});

test("a device pairs with the code and the number, and gets a session of its own", async () => {
  const sent = new FakeSocket;
  push.add(sent as never);
  const { code, request: id, secret, number } = await redeem();
  assert.match(number, /^\d{3}$/);

  //The local UI is told, with the same number
  const [pending] = devices.getRequests();
  assert.deepEqual({ ...pending, expires: "" }, { id, number, name: "iPhone (Safari)", address: pending.address, expires: "" });
  assert.match(pending.address, /127\.0\.0\.1/);
  assert.deepEqual(sent.sent.at(-1), { type: "pairing.requests", requests: [pending] });
  assert.deepEqual((await call("getPairingRequests", localCookie)).result, [pending]);

  //The code works once
  const again = await request("/pair/redeem", { body: { code } });
  assert.equal(again.status, 403);
  assert.match((await again.json() as { error: string }).error, /isn't valid anymore/);

  //Not answered yet, and not for who doesn't know the request's secret
  assert.deepEqual(await devices.collect(id, secret), { state: "pending" });
  assert.deepEqual(await devices.collect(id, "wrong"), { state: "expired" });
  assert.deepEqual(await (await request("/pair/wait", { body: { request: id, secret: "wrong" } })).json(), { state: "expired" });

  //The device waits for the answer, which comes with its session cookie
  const waiting = request("/pair/wait", { body: { request: id, secret } });
  assert.deepEqual(await call("answerPairingRequest", localCookie, { id, allow: true }), { status: 200, result: true });
  const answer = await waiting;
  assert.deepEqual(await answer.json(), { state: "allowed" });
  const setCookie = answer.headers.get("set-cookie")!;
  assert.match(setCookie, new RegExp(`^hooivork_device_${port}=[0-9a-f]{16}\\.[\\w-]{43}; Path=/; HttpOnly; SameSite=Strict; Max-Age=\\d+$`));
  const cookie = setCookie.split(";")[0];
  assert.deepEqual(devices.getRequests(), []);
  //The request is gone, and the list of devices changed
  assert.deepEqual(sent.sent.slice(-2), [{ type: "pairing.requests", requests: [] }, { type: "devices" }]);
  //Only once
  assert.deepEqual(await devices.collect(id, secret), { state: "expired" });
  assert.equal(await call("answerPairingRequest", localCookie, { id, allow: true }).then(r => r.result), false);

  //The session gives access
  assert.equal((await request("/", { cookie })).status, 200);
  const { status, result: list } = await call<Array<{ id: string; name: string }>>("listDevices", cookie);
  assert.equal(status, 200);
  assert.deepEqual(list.map(d => d.name), ["iPhone (Safari)"]);
  assert.equal(cookie.split("=")[1].split(".")[0], list[0].id);
  //Not with another secret, and not as the access token's cookie
  assert.equal((await request("/", { cookie: cookie.slice(0, -4) + "AAAA" })).status, 401);
  assert.equal((await request("/", { cookie: `hooivork_token_${port}=${cookie.split("=")[1]}` })).status, 401);

  //Only a hash of the secret is stored, in a file for the user only
  const stored = await readFile(config.paths.devices, "utf8");
  assert.ok(!stored.includes(cookie.split(".")[1]));
  assert.match(stored, /secretHash: [0-9a-f]{64}/);
  assert.equal(statSync(config.paths.devices).mode & 0o777, 0o600);
  //Another backend (after a restart) reads it
  assert.equal((await (new Devices).authenticate(cookie.split("=")[1]))?.id, list[0].id);
  await devices.revokeAll();
});

test("a paired device can't let other devices in", async () => {
  const cookie = await pair();
  for (const method of ["startPairing", "cancelPairing", "getPairingRequests", "answerPairingRequest"])
    assert.equal((await request(`/api/${method}`, { cookie, body: {} })).status, 403, method);
  assert.equal((await request("/api/startPairing", { cookie: localCookie, body: {} })).status, 200);

  //Its connection doesn't hear about pairing requests either
  const local = new FakeSocket, remote = new FakeSocket;
  push.add(local as never);
  push.add(remote as never, cookie.split("=")[1].split(".")[0]);
  await redeem();
  assert.equal(local.sent.filter(m => m.type === "pairing.requests").length, 1);
  assert.deepEqual(remote.sent, []);
  //But it does hear that the paired devices changed
  await pair();
  assert.deepEqual(remote.sent, [{ type: "devices" }]);
  devices.close();
  await devices.revokeAll();
});

test("a denied request pairs nothing", async () => {
  const { request: id, secret } = await redeem();
  const waiting = request("/pair/wait", { body: { request: id, secret } });
  assert.ok(devices.answer(id, false));
  const answer = await waiting;
  assert.deepEqual(await answer.json(), { state: "denied" });
  assert.equal(answer.headers.get("set-cookie"), null);
  assert.deepEqual(await devices.list(), []);
});

test("a pairing code stops working when a new one is made or it is cancelled", async () => {
  const first = devices.startPairing();
  const second = devices.startPairing();
  assert.notEqual(first.code, second.code);
  assert.equal((await request("/pair/redeem", { body: { code: first.code } })).status, 403);
  devices.cancelPairing();
  assert.equal((await request("/pair/redeem", { body: { code: second.code } })).status, 403);
  assert.equal((await request("/pair/redeem", { body: { code: "x".repeat(5000) } })).status, 400, "more than a pairing request needs");
});

test("revoking a device ends its session and cuts its connection off", async () => {
  const cookie = await pair();
  const other = await pair();
  const [id, otherId] = [cookie, other].map(c => c.split("=")[1].split(".")[0]);
  const socket = new FakeSocket, otherSocket = new FakeSocket, local = new FakeSocket;
  push.add(socket as never, id);
  push.add(otherSocket as never, otherId);
  push.add(local as never);

  assert.equal((await call("revokeDevice", localCookie, { id })).status, 200);
  assert.equal((await request("/", { cookie })).status, 401);
  assert.equal((await request("/", { cookie: other })).status, 200);
  assert.equal(socket.readyState, 3);
  assert.equal(otherSocket.readyState, 1);
  assert.equal(local.readyState, 1);
  assert.deepEqual((await devices.list()).map(d => d.id), [otherId]);

  //All of them
  await call("revokeDevice", localCookie, {});
  assert.equal((await request("/", { cookie: other })).status, 401);
  assert.equal(otherSocket.readyState, 3);
  assert.deepEqual(await devices.list(), []);
});

test("a device that wasn't seen for long has to pair again", async t => {
  const cookie = await pair();
  const session = cookie.split("=")[1];
  assert.ok(await devices.authenticate(session));
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 91 * 24 * 3600_000 });
  assert.equal(await devices.authenticate(session), null);
  assert.deepEqual(await devices.list(), []);
});

test("too many wrong pairing codes are refused for a while", async () => {
  devices.startPairing();
  let last = "";
  for (let i = 0; i < 12; i++)
    last = (await (await request("/pair/redeem", { body: { code: `wrong${i}` } })).json() as { error: string }).error;
  assert.match(last, /Too many attempts/);
});
