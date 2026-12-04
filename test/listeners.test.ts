/* Tests for the extra listeners (server/listeners.ts) and the Host check that goes with them (auth.ts) */

import assert from "node:assert/strict";
import * as http from "node:http";
import * as net from "node:net";
import { test } from "node:test";
import { Auth } from "../src/server/auth.ts";
import { Listeners } from "../src/server/listeners.ts";
import { getListenerError, getListenerHostHeader, normalizeListenerHost } from "../src/shared/settings.ts";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = (probe.address() as net.AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}

function get(port: number, host = `127.0.0.1:${port}`): Promise<number> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: "/", headers: { host } }, res => {
      res.resume();
      resolve(res.statusCode!);
    }).on("error", reject);
  });
}

function makeListeners() {
  const auth = new Auth("x".repeat(40), "127.0.0.1", 1);
  const listeners = new Listeners({
    auth,
    handleRequest: (req, res) => {
      res.writeHead(auth.isOurs(req) ? 200 : 403);
      res.end();
    },
    handleUpgrade: (_req, socket) => socket.destroy()
  });
  return { auth, listeners };
}

test("a listener's address is checked and normalized", () => {
  assert.equal(normalizeListenerHost(" [FD7A::1] "), "fd7a::1");
  assert.equal(getListenerHostHeader({ host: "fd7a::1", port: 80 }), "[fd7a::1]:80");
  assert.equal(getListenerError({ host: "arnold.local", port: 7800 }), "");
  assert.match(getListenerError({ host: "0.0.0.0", port: 7800 }), /every address/);
  assert.match(getListenerError({ host: "::", port: 7800 }), /every address/);
  assert.match(getListenerError({ host: "arnold.local", port: 0 }), /port/);
  assert.match(getListenerError({ host: "http://arnold.local", port: 7800 }), /isn't a host name/);
  assert.match(getListenerError({ host: "", port: 7800 }), /Enter a host name/);
});

test("listeners start and stop as the setting changes, and only their Host headers are accepted", async () => {
  const { auth, listeners } = makeListeners();
  const [a, b] = [await freePort(), await freePort()];
  await listeners.apply([{ host: "127.0.0.1", port: a }, { host: "localhost", port: b }]);
  assert.deepEqual(await listeners.getStatus(), [{ host: "127.0.0.1", port: a, state: "listening" }, { host: "localhost", port: b, state: "listening" }]);
  assert.equal(await get(a), 200);
  assert.equal(await get(a, `LOCALHOST:${b}`), 200, "the Host header of any listener, in any case");
  assert.equal(await get(a, `evil.example:${a}`), 403);

  //A connection that stays open (like a WebSocket) is cut off when its listener is removed
  const open = net.connect(a, "127.0.0.1").on("error", () => { }); //it is reset
  await new Promise(resolve => open.once("connect", resolve));
  const closed = new Promise(resolve => open.once("close", resolve));
  await listeners.apply([{ host: "localhost", port: b }]);
  await closed;
  await assert.rejects(get(a), /ECONNREFUSED/);
  assert.equal(auth.isOurs({ headers: { host: `127.0.0.1:${a}` } } as http.IncomingMessage), false, "its Host header is refused again");
  await listeners.close();
  assert.deepEqual(await listeners.getStatus(), []);
});

test("a listener that can't listen reports why, and is tried again", async () => {
  const { listeners } = makeListeners();
  const port = await freePort();
  const blocker = net.createServer();
  await new Promise<void>(resolve => blocker.listen(port, "127.0.0.1", resolve));
  await listeners.apply([{ host: "127.0.0.1", port }]);
  const [status] = await listeners.getStatus();
  assert.equal(status.state, "failed");
  assert.match(status.error!, /EADDRINUSE/);

  await new Promise(resolve => blocker.close(resolve));
  await listeners.apply([{ host: "127.0.0.1", port }]);
  assert.equal((await listeners.getStatus())[0].state, "listening");
  assert.equal(await get(port), 200);
  await listeners.close();
});
