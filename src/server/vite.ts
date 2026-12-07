/* Development only: runs the Vite dev server as a subprocess and proxies the UI's requests to it.

   Vite is a separate process on purpose. This process holds the shells and the running Claude turns, so it must
   keep running while you work on the UI. Vite hot-reloads the UI (HMR) by itself, and it can crash or be restarted
   (it is restarted here when it exits) without taking any shell with it.

   The browser only ever talks to our own port: page requests and Vite's HMR WebSocket are passed through, so they
   are covered by the same access control as everything else. */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import { createInterface } from "node:readline";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const viteBin = fileURLToPath(new URL("../../node_modules/vite/bin/vite.js", import.meta.url));

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = (probe.address() as net.AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}

/** How long (ms) a request waits for Vite to start, before it gets the waiting page */
const startWait = 10_000;

export class ViteDevServer {
  private port = 0;
  private child: ChildProcess | null = null;
  private stopped = false;
  private restartDelay = 500;
  /** Start even though another Vite dev server runs for this project (Vite refuses that by default) */
  private bypassLock: boolean;

  constructor(bypassLock = false) {
    this.bypassLock = bypassLock;
  }

  async start() {
    if (!existsSync(viteBin))
      throw new Error("--dev needs a checkout of Hooivork's source with its dependencies installed (npm install)");
    this.port = await getFreePort();
    this.spawn();
  }

  private spawn() {
    const started = Date.now();
    const child = spawn(process.execPath, [viteBin, "--port", String(this.port), "--strictPort", "--host", "127.0.0.1", ...(this.bypassLock ? ["--bypass-lock"] : [])], {
      cwd: projectRoot,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, FORCE_COLOR: process.stdout.isTTY ? "1" : "0" }
    });
    this.child = child;
    /* Show Vite's output as part of ours. Its "Local: http://..." line is left out: that is its own port, where the
       API isn't available. The application is opened through the URL the backend prints */
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", line => {
        // eslint-disable-next-line no-control-regex -- removing the color codes to look at the text
        const text = line.replace(/\x1b\[[0-9;]*m/g, "").trim();
        if (text && !/Local:\s+http/.test(text))
          console.log(`[vite] ${line.trim()}`);
      });
    }
    child.on("exit", (code, signal) => {
      if (this.child === child)
        this.child = null;
      if (this.stopped)
        return;
      //Back off when it keeps failing right away (eg. a broken vite.config.ts), until it's fixed
      this.restartDelay = Date.now() - started > 10_000 ? 500 : Math.min(this.restartDelay * 2, 10_000);
      console.error(`Vite exited (${signal ?? `code ${code}`}), restarting it in ${this.restartDelay}ms`);
      setTimeout(() => {
        if (!this.stopped)
          this.spawn();
      }, this.restartDelay);
    });
  }

  stop() {
    this.stopped = true;
    this.child?.kill("SIGTERM");
  }

  /** Pass a request on to Vite. While Vite is (re)starting, eg. right after the backend restarted and the page
      reloaded, a request without a body waits a while for it, instead of getting the waiting page right away */
  handleRequest(req: http.IncomingMessage, res: http.ServerResponse, waitUntil = Date.now() + startWait) {
    const proxied = http.request({ host: "127.0.0.1", port: this.port, method: req.method, path: req.url, headers: req.headers }, upstream => {
      res.writeHead(upstream.statusCode ?? 502, upstream.headers);
      upstream.pipe(res);
    });
    proxied.on("error", () => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if ((req.method === "GET" || req.method === "HEAD") && Date.now() < waitUntil && !this.stopped && !res.destroyed) {
        setTimeout(() => this.handleRequest(req, res, waitUntil), 200);
        return;
      }
      /* Vite is still starting (or restarting): let the page try again. Not with <meta http-equiv="refresh">: our
         URLs have a fragment (#!/workspace/...), and Chrome then only "navigates" to that fragment, without reloading */
      res.writeHead(503, { "content-type": "text/html; charset=utf-8", "retry-after": "1" });
      res.end(`<!doctype html><meta charset="utf-8"><title>Hooivork</title><p style="font: 14px system-ui; margin: 40px">Waiting for the Vite dev server…</p><script>setTimeout(() => location.reload(), 1000)</script>`);
    });
    if (req.method === "GET" || req.method === "HEAD")
      proxied.end(); //no body, and the request may be passed on again
    else
      req.pipe(proxied);
  }

  /** Pass a WebSocket upgrade (Vite's HMR connection) on to Vite */
  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
    const upstream = net.connect(this.port, "127.0.0.1", () => {
      const headers = Object.entries(req.headers).flatMap(([name, value]) => (Array.isArray(value) ? value : [value ?? ""]).map(v => `${name}: ${v}`));
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers.join("\r\n")}\r\n\r\n`);
      if (head.length)
        upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  }
}
