/* The launcher (src/server/launcher.ts): it starts the backend with an IPC channel, and starts it again when the
   backend asks for that. A small script stands in for the backend */

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { launch } from "../src/server/launcher.ts";

let dir = "";

/* Appends its arguments to runs.log on each start. Until it ran `restarts` times it asks for a restart (like
   restart.ts: exit once the message is sent), then it exits with code 3 */
const fakeBackend = `
import { appendFileSync, readFileSync } from "node:fs";
const log = new URL("./runs.log", import.meta.url);
appendFileSync(log, JSON.stringify({ args: process.argv.slice(2), ipc: typeof process.send === "function" }) + "\\n");
const runs = readFileSync(log, "utf8").trim().split("\\n").length;
if (runs <= Number(process.env.FAKE_RESTARTS))
  process.send({ type: "restart" }, undefined, {}, () => process.exit(0));
else
  process.exit(3);
`;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "hooivork-launcher-"));
  await writeFile(path.join(dir, "backend.mjs"), fakeBackend);
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function readRuns() {
  return (await readFile(path.join(dir, "runs.log"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as { args: string[]; ipc: boolean });
}

test("starts the backend again with the same arguments when it asks for a restart", async () => {
  await rm(path.join(dir, "runs.log"), { force: true });
  process.env.FAKE_RESTARTS = "2";
  const logged: string[] = [];
  const code = await launch(path.join(dir, "backend.mjs"), ["--dev", "--port", "7799"], { log: text => logged.push(text) });
  assert.equal(code, 3);
  const runs = await readRuns();
  assert.equal(runs.length, 3);
  for (const run of runs)
    assert.deepEqual(run, { args: ["--dev", "--port", "7799"], ipc: true });
  assert.equal(logged.filter(text => /Restarting/.test(text)).length, 2);
});

test("exits along with the backend when it doesn't ask for a restart", async () => {
  await rm(path.join(dir, "runs.log"), { force: true });
  process.env.FAKE_RESTARTS = "0";
  const code = await launch(path.join(dir, "backend.mjs"), [], { log: () => { } });
  assert.equal(code, 3);
  assert.equal((await readRuns()).length, 1);
});
