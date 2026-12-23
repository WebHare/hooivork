/* Tests for how the built UI is served (createUIHandler in http.ts): after an update, the browser may not show the page
   of the old version from its cache */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import { createUIHandler } from "../src/server/http.ts";

const dir = mkdtempSync(path.join(tmpdir(), "hooivork-test-"));
let server: Server;
let origin = "";

before(async () => {
  mkdirSync(path.join(dir, "assets"));
  writeFileSync(path.join(dir, "index.html"), "<html>");
  writeFileSync(path.join(dir, "assets/index-abc.js"), "1");
  server = createServer(createUIHandler(dir));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});

test("The browser asks for the page every time, and keeps the assets", async () => {
  const page = await fetch(`${origin}/`);
  assert.equal(page.headers.get("cache-control"), "no-cache");
  const unchanged = await fetch(`${origin}/`, { headers: { "if-none-match": page.headers.get("etag")! } });
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.headers.get("cache-control"), "no-cache");
  assert.match((await fetch(`${origin}/assets/index-abc.js`)).headers.get("cache-control")!, /immutable/);
});

test("An asset that isn't there isn't remembered as missing", async () => {
  const missing = await fetch(`${origin}/assets/index-old.js`);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("cache-control"), "no-store");
});
