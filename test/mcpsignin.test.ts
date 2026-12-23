/* Tests for signing in to an MCP server from the MCP servers settings: McpSignIns (mcpsignin.ts) with a fake Claude Code, and
   the page the provider sends the browser back to, GET /mcp-oauth/callback (http.ts), behind the access control */

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { McpServerStatus, Options } from "@anthropic-ai/claude-agent-sdk";
import { McpSignIns, type McpAuthResult } from "../src/server/mcpsignin.ts";
import { Auth } from "../src/server/auth.ts";
import { createRequestHandler } from "../src/server/http.ts";
import type { QueryFunction } from "../src/server/conversations.ts";
import { eventually } from "./helpers.ts";

/** A fake Claude Code that signs in: mcpAuthenticate() answers with `answer` (given the redirectUri), and records
    what it was asked */
function fakeSignIn(answer: (redirectUri?: string) => McpAuthResult, servers: McpServerStatus[] = [{ name: "portal", status: "needs-auth" }]) {
  const calls = { started: [] as Options[], authenticate: [] as Array<{ server: string; redirectUri?: string }>, submitted: [] as string[], aborted: 0 };
  const query = (({ options }: Parameters<QueryFunction>[0]) => {
    calls.started.push(options);
    options.abortController!.signal.addEventListener("abort", () => calls.aborted++);
    return {
      mcpServerStatus: async () => servers,
      mcpAuthenticate: async (server: string, redirectUri?: string) => {
        calls.authenticate.push({ server, redirectUri });
        return answer(redirectUri);
      },
      mcpSubmitOAuthCallbackUrl: async (_server: string, url: string) => {
        if (!new URL(url).searchParams.has("code"))
          throw new Error("Invalid callback URL: missing authorization code.");
        calls.submitted.push(url);
        return {};
      }
    };
  }) as unknown as QueryFunction;
  return { query, calls, servers };
}

const folders = { cwd: "/work", additionalDirectories: ["/other"] };
const redirectUri = "http://192.168.1.5:7775/mcp-oauth/callback";

test("Signing in through Hooivork's own address: the address the browser comes back to goes to Claude Code", async () => {
  const fake = fakeSignIn(uri => ({ authUrl: "https://auth.example.com/authorize?x=1", requiresUserAction: true, callbackExpected: true, redirectScheme: "custom", state: "s1" }));
  const signIns = new McpSignIns(fake.query);
  const done: string[] = [];
  const started = await signIns.start({ ...folders, server: "portal", redirectUri, onDone: server => done.push(server) });
  assert.deepEqual({ ...started, id: undefined }, { id: undefined, authUrl: "https://auth.example.com/authorize?x=1", callback: "hooivork", done: false });
  assert.equal(fake.calls.started[0].cwd, "/work", "in the conversation's folder");
  assert.deepEqual(fake.calls.started[0].additionalDirectories, ["/other"]);
  assert.deepEqual(fake.calls.authenticate, [{ server: "portal", redirectUri }]);
  assert.equal(signIns.getStatus(started.id).state, "waiting");

  await assert.rejects(signIns.submitCallback("http://192.168.1.5:7775/mcp-oauth/callback?code=c&state=other"), /no longer running/, "another sign-in's state");
  assert.equal(await signIns.submitCallback("http://192.168.1.5:7775/mcp-oauth/callback?code=c1&state=s1"), "portal");
  assert.deepEqual(fake.calls.submitted, [`${redirectUri}?code=c1&state=s1`]);
  assert.equal(signIns.getStatus(started.id).state, "done");
  assert.deepEqual(done, ["portal"]);
  assert.equal(fake.calls.aborted, 1, "Claude Code was stopped");
  await assert.rejects(signIns.submitCallback("http://192.168.1.5:7775/mcp-oauth/callback?code=c1&state=s1"), /no longer running/, "only once");
});

test("Signing in through localhost: done once Claude Code has connected, or with the pasted address", async () => {
  const fake = fakeSignIn(() => ({ authUrl: "https://auth.example.com/a", requiresUserAction: true, callbackExpected: true, redirectScheme: "localhost", state: "s2" }));
  const signIns = new McpSignIns(fake.query, { pollMs: 5 });
  const started = await signIns.start({ ...folders, server: "portal", redirectUri });
  assert.equal(started.callback, "localhost", "the server didn't take Hooivork's address");
  fake.servers[0] = { name: "portal", status: "connected" };
  await eventually(async () => assert.equal(signIns.getStatus(started.id).state, "done"));

  //A browser elsewhere: the address it ended up on is pasted
  fake.servers[0] = { name: "portal", status: "needs-auth" };
  const pasted = await signIns.start({ ...folders, server: "portal" });
  await assert.rejects(signIns.submitCallback("not an address", pasted.id), /not an address/);
  await assert.rejects(signIns.submitCallback("http://localhost:1234/callback?state=s2", pasted.id), /missing authorization code/);
  assert.equal(signIns.getStatus(pasted.id).state, "waiting", "a wrong address leaves it waiting for the right one");
  await signIns.submitCallback("http://localhost:1234/callback?code=c2&state=s2", pasted.id);
  assert.equal(fake.calls.submitted.at(-1), "http://localhost:1234/callback?code=c2&state=s2", "as pasted");
  assert.equal(signIns.getStatus(pasted.id).state, "done");
});

test("A claude.ai connector is connected on claude.ai; unknown servers and servers that need nothing", async () => {
  const fake = fakeSignIn(() => ({ authUrl: "https://claude.ai/settings/connectors/x", requiresUserAction: true, callbackExpected: false }),
    [{ name: "claude.ai Slack", status: "needs-auth" }]);
  const signIns = new McpSignIns(fake.query);
  const done: string[] = [];
  const started = await signIns.start({ ...folders, server: "claude.ai Slack", onDone: server => done.push(server) });
  assert.equal(started.callback, "none");
  assert.equal(started.authUrl, "https://claude.ai/settings/connectors/x");
  assert.equal(fake.calls.aborted, 1, "nothing to wait for");
  assert.deepEqual(done, [], "connected later, on claude.ai");

  //claude.ai connectors show up a moment after Claude Code started
  const late = fakeSignIn(() => ({ requiresUserAction: false }), []);
  setTimeout(() => late.servers.push({ name: "claude.ai Notion", status: "needs-auth" }), 20);
  assert.equal((await new McpSignIns(late.query, { pollMs: 5 }).start({ ...folders, server: "claude.ai Notion" })).done, true);

  const ready = new McpSignIns(fakeSignIn(() => ({ requiresUserAction: false })).query);
  assert.equal((await ready.start({ ...folders, server: "portal" })).done, true);
});

test("A sign-in that takes too long, or is cancelled, fails", async () => {
  const fake = fakeSignIn(() => ({ authUrl: "https://auth.example.com/a", requiresUserAction: true, callbackExpected: true, redirectScheme: "custom", state: "s3" }));
  const slow = new McpSignIns(fake.query, { timeoutMs: 20 });
  const started = await slow.start({ ...folders, server: "portal", redirectUri });
  await eventually(async () => assert.match(slow.getStatus(started.id).error ?? "", /too long/));

  const signIns = new McpSignIns(fake.query);
  const cancelled = await signIns.start({ ...folders, server: "portal", redirectUri });
  signIns.cancel(cancelled.id);
  assert.equal(signIns.getStatus(cancelled.id).error, "Cancelled");
  assert.equal(signIns.getStatus("unknown").state, "failed");
});

/* GET /mcp-oauth/callback */

const token = "t".repeat(40);
let server: Server;
let port = 0;
let cookie = "";
const submitted: string[] = [];

before(async () => {
  //The port must be known before Auth, which only accepts Host headers with it
  server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  cookie = `hooivork_token_${port}=${token}`;
  server.on("request", createRequestHandler({
    auth: new Auth(token, "127.0.0.1", port),
    api: {},
    mcpSignInCallback: async url => {
      submitted.push(url);
      if (new URL(url).searchParams.get("state") !== "good")
        throw new Error("This sign-in is no longer running.");
      return "portal <b>";
    },
    fallback: (_req, res) => res.writeHead(404).end()
  }));
});
after(() => server?.close());

function get(urlPath: string, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${port}${urlPath}`, { headers, redirect: "manual" });
}

test("Without the cookie, the callback page only loads itself again, once, and hands nothing on", async () => {
  const first = await get("/mcp-oauth/callback?code=c&state=good");
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("referrer-policy"), "no-referrer");
  const page = await first.text();
  assert.match(page, /location\.replace/);
  assert.doesNotMatch(page, /code=c|good/, "the page doesn't contain the sign-in's data");
  assert.deepEqual(submitted, []);

  assert.equal((await get("/mcp-oauth/callback?code=c&state=good&hooivork_reload=1")).status, 401, "still no cookie: not logged in");
  assert.equal((await get("/mcp-oauth/callback?code=c&state=good", { origin: "https://evil.example.com" })).status, 403, "the access control comes first");
  assert.deepEqual(submitted, []);
});

test("With the cookie, the callback hands the address on to the sign-in", async () => {
  const ok = await get("/mcp-oauth/callback?code=c&state=good&hooivork_reload=1", { cookie });
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /Signed in to portal &#60;b&#62;/, "escaped");
  //Only its query counts: the sign-in puts it after the redirectUri it gave
  assert.deepEqual(submitted.map(url => new URL(url).search), ["?code=c&state=good"], "without the reload marker");

  const failed = await get("/mcp-oauth/callback?code=c&state=bad", { cookie });
  assert.equal(failed.status, 400);
  assert.match(await failed.text(), /no longer running/);

  const denied = await get("/mcp-oauth/callback?error=access_denied&error_description=Nope", { cookie });
  assert.match(await denied.text(), /The provider says: Nope/);
  assert.equal(submitted.length, 2, "a refused sign-in isn't handed on");
});

test("Signing in for a conversation of another Claude account: Claude Code gets that account's folder", async () => {
  const fake = fakeSignIn(() => ({ authUrl: "https://auth.example.com/authorize", requiresUserAction: true, callbackExpected: true, redirectScheme: "custom", state: "s1" }));
  const signIns = new McpSignIns(fake.query);
  await signIns.start({ ...folders, configDir: "/accounts/work", server: "portal", redirectUri });
  assert.equal(fake.calls.started[0].env?.CLAUDE_CONFIG_DIR, "/accounts/work", "the credentials go to the account's folder");
  await signIns.start({ ...folders, server: "portal", redirectUri });
  assert.equal(fake.calls.started[1].env?.CLAUDE_CONFIG_DIR, process.env.CLAUDE_CONFIG_DIR, "the default account: as Hooivork was started");
});
