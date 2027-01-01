#!/usr/bin/env node
/* The Hooivork backend: one process that runs the Claude conversations, and hosts the UI.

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
import { WebSocketServer } from "ws";
import { createAPI, localOnlyCalls, type Services } from "./api.ts";
import { Auth, getSession, loadToken } from "./auth.ts";
import { Devices } from "./devices.ts";
import { KeepAwake, wantsKeepAwake } from "./keepawake.ts";
import { writeChatLog } from "./chatlog.ts";
import { ensureHomeDir, getBaseUrl, homeDir, loadConfig, setBaseUrl, setOwnHostsSource } from "./config.ts";
import { Listeners } from "./listeners.ts";
import { readSettings, settingsEvents, type Settings } from "./settings.ts";
import { ConversationRunner } from "./conversations.ts";
import { SlashCommandSource } from "./slashcommands.ts";
import { McpToolSource } from "./mcptools.ts";
import { McpSignIns } from "./mcpsignin.ts";
import { BlockerRunner } from "./blockers.ts";
import { getLoadedPlugins, loadPlugins } from "./plugins.ts";
import { PushServer } from "./push.ts";
import { setStopBackend } from "./restart.ts";
import { AccountUsage } from "./usage.ts";
import { findAccountOfConfigDir } from "./accounts.ts";
import { UpdateMonitor } from "./updates.ts";
import { findConversation, readState, removeTerminalLogs, removeTodoLists, setLastMessage } from "./state.ts";
import { trackUnread } from "./unread.ts";
import { ViteDevServer } from "./vite.ts";
import { createRequestHandler, createUIHandler } from "./http.ts";
import { browsers } from "./browser.ts";
import { getPromptCacheExpiry } from "./browserexpiry.ts";

/* The packaged Electron app runs this with its own Node: Electron's executable with ELECTRON_RUN_AS_NODE (see
   electron/src/main.ts). Nothing this starts should get that: Claude, its tools and the editors the plugins open
   would otherwise start any Electron app (eg. VS Code's `code`) as Node */
delete process.env.ELECTRON_RUN_AS_NODE;

const { values: args } = parseArgs({
  options: {
    dev: { type: "boolean", default: false },
    "bypass-lock": { type: "boolean", default: false },
    open: { type: "boolean", default: false },
    port: { type: "string" }
  }
});

const clientDir = fileURLToPath(new URL("../../dist/client", import.meta.url));

async function main() {
  await ensureHomeDir();
  const config = await loadConfig();
  const port = Number(args.port) || Number(process.env.HOOIVORK_PORT) || config.port;
  setBaseUrl(config.host, port);
  await loadPlugins(config);

  const auth = new Auth(await loadToken(), config.host, port);
  setOwnHostsSource(() => auth.getHosts());
  const services: Services = { conversations: new ConversationRunner, usage: new AccountUsage, updates: new UpdateMonitor, blockers: new BlockerRunner, slashCommands: new SlashCommandSource, mcpTools: new McpToolSource, mcpSignIns: new McpSignIns, devices: new Devices };
  await removeTerminalLogs();
  await removeTodoLists();
  //Keep the readable log in the workspace's folder up to date
  services.conversations.on("turnEnded", (workspaceId: string, convId: string) => {
    writeChatLog(workspaceId, convId).catch((e: Error) => console.error(`Cannot write the log of conversation ${convId}: ${e.message}`));
  });
  //A turn used some of its account's plan limits: fetch them again for the usage meter
  services.conversations.on("turnEnded", async (workspaceId: string, convId: string) => {
    const conv = findConversation(await readState(), convId);
    const account = findAccountOfConfigDir(await readSettings(), conv?.claudeConfigDir);
    if (account)
      services.usage?.turnEnded(account.id);
  });
  void services.usage!.start();
  services.updates!.start();
  //A conversation's browser closes by itself when the conversation's prompt cache expires
  browsers.setExpiryPolicy({ promptCacheExpiry: getPromptCacheExpiry, isRunning: convId => services.conversations.getLive(convId).running });
  const api = createAPI(services) as Record<string, (params: unknown) => Promise<unknown>>;
  const push = new PushServer(services);
  trackUnread([services.conversations, services.blockers!], push);
  //Checks that were due while the backend didn't run, run now
  services.blockers!.start();
  //The time of the last message, shown in the conversation list
  services.conversations.on("turnEnded", (_workspaceId: string, convId: string) => {
    setLastMessage(convId).catch((e: Error) => console.error(`Cannot store the time of the last message: ${e.message}`));
  });

  let vite: ViteDevServer | null = null;
  let serveUI: ReturnType<typeof createUIHandler> | null = null;
  if (args.dev) {
    vite = new ViteDevServer(args["bypass-lock"]);
    await vite.start();
  } else {
    if (!existsSync(clientDir))
      throw new Error(`The UI hasn't been built (${clientDir} doesn't exist). Run 'npm run build' first, or use 'npm run dev'`);
    serveUI = createUIHandler(clientDir);
  }

  //The access control, the API, the download of a conversation's log, the end of an MCP sign-in, then the UI (see
  //http.ts)
  const handleRequest = createRequestHandler({
    auth,
    api,
    mcpSignInCallback: callbackUrl => services.mcpSignIns!.submitCallback(callbackUrl),
    devices: services.devices,
    localOnlyCalls,
    fallback: (req, res) => {
      if (vite)
        return vite.handleRequest(req, res);
      serveUI!(req, res);
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  const handleUpgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    void (async () => {
      const session = auth.isOurs(req) ? await getSession(auth, services.devices, req) : null;
      if (!session)
        socket.destroy();
      else if (new URL(req.url ?? "/", "http://localhost").pathname === "/ws")
        //A paired device's connection is cut off when its access is taken away
        wss.handleUpgrade(req, socket, head, ws => push.add(ws, session.kind === "device" ? session.device.id : null));
      else if (vite)
        vite.handleUpgrade(req, socket, head); //Vite's HMR connection
      else
        socket.destroy();
    })().catch(() => socket.destroy());
  };

  const server = http.createServer(handleRequest);
  server.on("upgrade", handleUpgrade);
  //The extra addresses of the `listeners` setting, see listeners.ts
  const listeners = new Listeners({ auth, handleRequest, handleUpgrade });
  services.listeners = { main: { host: config.host, port }, listeners };
  settingsEvents.on("changed", (settings: Settings) => void listeners.apply(settings.listeners));
  //Keep the computer awake while devices are paired (the keepAwake setting, see keepawake.ts)
  const keepAwake = services.keepAwake = new KeepAwake;
  const applyKeepAwake = async (settings?: Settings) => {
    try {
      keepAwake.set(wantsKeepAwake(settings ?? await readSettings(), (await services.devices!.list()).length));
    } catch (e) {
      console.error(`Cannot tell whether to keep this computer awake: ${(e as Error).message}`);
    }
  };
  settingsEvents.on("changed", (settings: Settings) => void applyKeepAwake(settings));
  services.devices!.on("changed", () => void applyKeepAwake());
  void applyKeepAwake();

  let stopping = false;
  function stop() {
    if (stopping)
      return;
    stopping = true;
    console.log("\nStopping Hooivork");
    services.conversations.close();
    services.blockers?.close();
    services.mcpSignIns?.close();
    services.devices?.close();
    keepAwake.close();
    services.usage?.stop();
    services.updates?.stop();
    vite?.stop();
    //The conversations' browsers are child processes: don't leave them behind
    void browsers.closeAll().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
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
