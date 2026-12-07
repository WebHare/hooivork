#!/usr/bin/env node
/* The Hooivork backend: one process that runs the terminals and the Claude conversations, and hosts the UI.

   node src/server/main.ts [--dev [--bypass-lock]] [--port <port>] [--open]

   Normally started by the launcher (launcher.ts, with the same arguments), which can start it again: see restart.ts.
   Installed from npm the launcher runs as `hooivork`: dist/server/launcher.js and main.js, compiled by
   `npm run build:server` (Node won't strip types from files in node_modules), next to the UI in dist/client. --dev
   only works in a checkout.

   --dev          serve the UI through a Vite dev server (a subprocess, see vite.ts) instead of the build in dist/client
   --bypass-lock  with --dev: start Vite even though another one runs for this project (a second backend for testing)
   --open         open the application in the browser */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import * as http from "node:http";
import { fileURLToPath } from "node:url";
import type { Duplex } from "node:stream";
import { parseArgs } from "node:util";
import sirv from "sirv";
import { WebSocketServer } from "ws";
import { createAPI, type Services } from "./api.ts";
import { Auth, loadToken } from "./auth.ts";
import { writeChatLog } from "./chatlog.ts";
import { ensureHomeDir, getBaseUrl, homeDir, loadConfig, setBaseUrl } from "./config.ts";
import { Listeners } from "./listeners.ts";
import { readSettings, settingsEvents, type Settings } from "./settings.ts";
import { ConversationRunner } from "./conversations.ts";
import { SlashCommandSource } from "./slashcommands.ts";
import { McpToolSource } from "./mcptools.ts";
import { BlockerRunner } from "./blockers.ts";
import { getLoadedPlugins, loadPlugins } from "./plugins.ts";
import { PushServer } from "./push.ts";
import { setStopBackend } from "./restart.ts";
import { UsageMonitor } from "./usage.ts";
import { UpdateMonitor } from "./updates.ts";
import { setLastMessage } from "./state.ts";
import { TerminalRunner } from "./terminals.ts";
import { trackUnread } from "./unread.ts";
import { ViteDevServer } from "./vite.ts";
import { maxImageBytes, maxPromptImages } from "../shared/images.ts";
import { maxPromptFilesBytes } from "../shared/files.ts";

const { values: args } = parseArgs({
  options: {
    dev: { type: "boolean", default: false },
    "bypass-lock": { type: "boolean", default: false },
    open: { type: "boolean", default: false },
    port: { type: "string" }
  }
});

/** Large enough for a message with the most images (maxPromptImages of maxImageBytes) and files (maxPromptFilesBytes)
    it may have, as base64 */
const maxBodySize = Math.ceil((maxPromptImages * maxImageBytes + maxPromptFilesBytes) * 4 / 3) + 10 * 1024 * 1024;
const clientDir = fileURLToPath(new URL("../../dist/client", import.meta.url));

function sendText(res: http.ServerResponse, status: number, text: string) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(text);
}

function sendJSON(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBodySize)
      throw new Error("Request too large");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : undefined;
}

async function main() {
  await ensureHomeDir();
  const config = await loadConfig();
  const port = Number(args.port) || Number(process.env.HOOIVORK_PORT) || config.port;
  setBaseUrl(config.host, port);
  await loadPlugins(config);

  const auth = new Auth(await loadToken(), config.host, port);
  const services: Services = { conversations: new ConversationRunner, terminals: new TerminalRunner, usage: new UsageMonitor, updates: new UpdateMonitor, blockers: new BlockerRunner, slashCommands: new SlashCommandSource, mcpTools: new McpToolSource };
  await services.terminals.recoverSessions();
  //Keep the readable log in the task's folder up to date
  services.conversations.on("turnEnded", (taskId: string, convId: string) => {
    writeChatLog(taskId, convId).catch((e: Error) => console.error(`Cannot write the log of conversation ${convId}: ${e.message}`));
  });
  //A turn used some of Claude's plan limits: fetch them again for the usage meter
  services.conversations.on("turnEnded", () => services.usage?.turnEnded());
  services.usage!.start();
  services.updates!.start();
  const api = createAPI(services) as Record<string, (params: unknown) => Promise<unknown>>;
  const push = new PushServer(services);
  trackUnread([services.conversations, services.terminals, services.blockers!], push);
  //Checks that were due while the backend didn't run, run now
  services.blockers!.start();
  //The time of the last message, shown in the conversation list
  for (const runner of [services.conversations, services.terminals])
    runner.on("turnEnded", (_taskId: string, convId: string) => {
      setLastMessage(convId).catch((e: Error) => console.error(`Cannot store the time of the last message: ${e.message}`));
    });

  let vite: ViteDevServer | null = null;
  let serveStatic: ReturnType<typeof sirv> | null = null;
  if (args.dev) {
    vite = new ViteDevServer(args["bypass-lock"]);
    await vite.start();
  } else {
    if (!existsSync(clientDir))
      throw new Error(`The UI hasn't been built (${clientDir} doesn't exist). Run 'npm run build' first, or use 'npm run dev'`);
    serveStatic = sirv(clientDir, { single: true, etag: true });
  }

  const handleRequest: http.RequestListener = (req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (!auth.isOurs(req))
        return sendText(res, 403, "Forbidden");

      //The URL printed at startup: store the token in a cookie and get it out of the address bar
      if (req.method === "GET" && url.searchParams.has("token")) {
        if (!auth.isValidToken(url.searchParams.get("token")))
          return sendText(res, 403, "Invalid token");
        res.writeHead(302, { "set-cookie": auth.getCookieHeader(), location: "/" });
        return res.end();
      }
      if (!auth.hasValidCookie(req))
        return sendText(res, 401, "Not logged in. Open the URL that Hooivork printed when it started (it contains the access token).");

      if (url.pathname.startsWith("/api/")) {
        const method = url.pathname.slice(5);
        if (req.method !== "POST" || !Object.hasOwn(api, method))
          return sendJSON(res, 404, { error: `No such API call '${method}'` });
        try {
          return sendJSON(res, 200, { result: await api[method](await readBody(req)) ?? null });
        } catch (e) {
          return sendJSON(res, 400, { error: (e as Error).message });
        }
      }

      if (vite)
        return vite.handleRequest(req, res);
      serveStatic!(req, res, () => sendText(res, 404, "Not found"));
    })().catch(e => {
      console.error(e);
      if (!res.headersSent)
        sendText(res, 500, "Internal error");
      else
        res.destroy();
    });
  };

  const wss = new WebSocketServer({ noServer: true });
  const handleUpgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!auth.isOurs(req) || !auth.hasValidCookie(req)) {
      socket.destroy();
      return;
    }
    if (new URL(req.url ?? "/", "http://localhost").pathname === "/ws")
      wss.handleUpgrade(req, socket, head, ws => push.add(ws));
    else if (vite)
      vite.handleUpgrade(req, socket, head); //Vite's HMR connection
    else
      socket.destroy();
  };

  const server = http.createServer(handleRequest);
  server.on("upgrade", handleUpgrade);
  //The extra addresses of the `listeners` setting, see listeners.ts
  const listeners = new Listeners({ auth, handleRequest, handleUpgrade });
  services.listeners = { main: { host: config.host, port }, listeners };
  settingsEvents.on("changed", (settings: Settings) => void listeners.apply(settings.listeners));

  let stopping = false;
  function stop() {
    if (stopping)
      return;
    stopping = true;
    console.log("\nStopping Hooivork");
    services.terminals.close(); //writes the end markers to the terminal logs
    services.conversations.close();
    services.blockers?.close();
    services.usage?.stop();
    services.updates?.stop();
    vite?.stop();
    process.exit(0);
  }
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
  setStopBackend(stop);
  //Under the launcher: when it is gone (eg. killed), nobody would restart us or stop us with it, so stop
  if (process.send)
    process.on("disconnect", stop);

  server.on("error", e => {
    console.error(`Cannot listen on ${config.host}:${port}: ${e.message}`);
    vite?.stop();
    process.exit(1);
  });
  server.listen(port, config.host, async () => {
    const url = getBaseUrl();
    const plugins = getLoadedPlugins().map(p => p.name).join(", ") || "none";
    console.log(`Hooivork is running${args.dev ? " (development: the UI is served by Vite)" : ""}`);
    console.log(`  Open:    ${url}?token=${encodeURIComponent(auth.getToken())}`);
    console.log(`  Data:    ${homeDir}`);
    console.log(`  Plugins: ${plugins}`);
    try {
      await listeners.apply((await readSettings()).listeners);
    } catch (e) {
      console.error(`Cannot read the settings for the extra listeners: ${(e as Error).message}`);
    }
    if (args.open)
      execFile(process.platform === "darwin" ? "open" : "xdg-open", [`${url}?token=${encodeURIComponent(auth.getToken())}`], () => { });
  });
}

main().catch(e => {
  console.error((e as Error).message);
  process.exit(1);
});
