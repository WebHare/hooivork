/* Tests for Hooivork's commands (cli.ts), eg. `hooivork run`, against a fake backend: an HTTP server that records
   the API calls. They run against a temporary data folder */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { runCommandLine } = await import("../src/server/cli.ts");

/** The API calls the fake backend got, and what it answers */
const calls: Array<{ url: string; cookie: string; body: unknown }> = [];
let answer: (body: Record<string, unknown>) => { status: number; body: unknown } = () => ({ status: 200, body: { result: null } });

const server = http.createServer((req, res) => {
  let text = "";
  req.on("data", chunk => text += chunk);
  req.on("end", () => {
    const body = JSON.parse(text) as Record<string, unknown>;
    calls.push({ url: req.url ?? "", cookie: req.headers.cookie ?? "", body });
    const { status, body: reply } = answer(body);
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(reply));
  });
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;
after(() => server.close());

/** Run a command line, with what it prints and its exit code */
async function run(argv: string[]) {
  const out: string[] = [], err: string[] = [];
  const { log, error } = console;
  console.log = (...args: unknown[]) => void out.push(args.join(" "));
  console.error = (...args: unknown[]) => void err.push(args.join(" "));
  process.exitCode = undefined;
  try {
    await runCommandLine(argv);
  } finally {
    console.log = log;
    console.error = error;
  }
  const exitCode = process.exitCode;
  process.exitCode = undefined; //not this test process's
  return { out: out.join("\n"), err: err.join("\n"), exitCode };
}

test("without an access token it says Hooivork hasn't run with the data folder", async () => {
  const { err, exitCode } = await run(["run", "review"]);
  assert.equal(exitCode, 1);
  assert.match(err, /hasn't run with data folder .* yet/);
  assert.equal(calls.length, 0);
});

test("hooivork run calls runMacro on the backend of the data folder, logged in like the browser, and prints the link", async () => {
  writeFileSync(path.join(home, "config.yml"), `port: ${port}\n`);
  writeFileSync(path.join(home, "token"), "a".repeat(43) + "\n");
  const link = `http://127.0.0.1:${port}/#!/workspace/11111111-2222-4333-8444-555555555555/conversation/abcdefabcdef`;
  answer = () => ({ status: 200, body: { result: { workspaceId: "w", convId: "abcdefabcdef", draftId: "", link } } });

  const { out, exitCode } = await run(["run", "--title", "Review the tests", "review", "the", "tests"]);
  assert.equal(exitCode, undefined);
  assert.equal(out, link);
  assert.deepEqual(calls.at(-1), {
    url: "/api/runMacro", cookie: `hooivork_token_${port}=${"a".repeat(43)}`,
    body: { name: "review", text: "the tests", title: "Review the tests", draft: false }
  });

  //No text and no title: empty. --draft
  await run(["run", "--draft", "status"]);
  assert.deepEqual(calls.at(-1)!.body, { name: "status", text: "", title: "", draft: true });
});

test("hooivork run reports the backend's error, and when nothing answers", async () => {
  answer = () => ({ status: 500, body: { error: "There is no macro named 'nope'. The macros are: review" } });
  const refused = await run(["run", "nope"]);
  assert.equal(refused.exitCode, 1);
  assert.equal(refused.err, "Error: There is no macro named 'nope'. The macros are: review");

  answer = () => ({ status: 401, body: {} });
  assert.match((await run(["run", "review"])).err, /doesn't accept the access token/);

  //A port nothing listens on
  const closed = http.createServer();
  await new Promise<void>(resolve => closed.listen(0, "127.0.0.1", resolve));
  const closedPort = (closed.address() as AddressInfo).port;
  await new Promise(resolve => closed.close(resolve));
  writeFileSync(path.join(home, "config.yml"), `port: ${closedPort}\n`);
  const down = await run(["run", "review"]);
  assert.equal(down.exitCode, 1);
  assert.match(down.err, new RegExp(`Hooivork isn't running: nothing answers at http://127\\.0\\.0\\.1:${closedPort}/`));
  writeFileSync(path.join(home, "config.yml"), `port: ${port}\n`);
});

test("a wrong command line shows the help and fails, without calling the backend", async () => {
  const before = calls.length;
  for (const argv of [["run"], ["run", "--nope", "review"], ["frobnicate"]]) {
    const { exitCode, out, err } = await run(argv);
    assert.equal(exitCode, 1, argv.join(" "));
    assert.match(out + err, /hooivork/);
  }
  assert.equal(calls.length, before);
});
