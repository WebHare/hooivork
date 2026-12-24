/* The extra addresses the backend listens on, next to the one in config.yml: the `listeners` setting (see
   doc/settings.md). They serve exactly what the main address serves, behind the same access control (auth.ts): the
   access token is needed on each of them, and their Host header is accepted only while they're configured.

   A change of the setting applies right away: new listeners start, removed ones stop and their connections (also the
   WebSockets) are cut off, so a removed address gives no access anymore. */

import * as http from "node:http";
import * as os from "node:os";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { getListenerHostHeader, type Listener, type NetworkAddress } from "../shared/settings.ts";
import type { Auth } from "./auth.ts";

export interface ListenerStatus extends Listener {
  /** "listening", or "failed" (eg. the address is in use, or the host name isn't an address of this machine) */
  state: "listening" | "failed";
  /** Why it failed */
  error?: string;
}

/** The names of the network interfaces that VPNs make: utun (macOS: WireGuard, Tailscale and others), tun and tap,
    wg (WireGuard), tailscale, zt and feth (ZeroTier) */
const vpnInterface = /^(utun|tun|tap|wg|tailscale|zt|feth)/i;

/** The addresses of this machine that another device could reach: IPv4, not loopback or link-local. VPNs first */
export function getNetworkAddresses(interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): NetworkAddress[] {
  const result: NetworkAddress[] = [];
  for (const [name, addresses] of Object.entries(interfaces))
    for (const info of addresses ?? [])
      if (info.family === "IPv4" && !info.internal && !info.address.startsWith("169.254."))
        result.push({ address: info.address, interface: name, vpn: vpnInterface.test(name) });
  return result.sort((a, b) => Number(b.vpn) - Number(a.vpn));
}

interface Running {
  listener: Listener;
  server: http.Server;
  sockets: Set<Duplex>;
  state: ListenerStatus["state"];
  error?: string;
}

/** The Host headers that a browser sends for a listener. For port 80 it leaves the port out */
function getHostHeaders(listener: Listener) {
  const header = getListenerHostHeader(listener);
  return listener.port === 80 ? [header, header.replace(/:80$/, "")] : [header];
}

export class Listeners {
  private running = new Map<string, Running>();
  /** The keys of the listeners in the order of the setting */
  private order: string[] = [];
  private handleRequest: http.RequestListener;
  private handleUpgrade: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void;
  private auth: Auth;
  /** The last apply, which getStatus waits for */
  private applying: Promise<void> = Promise.resolve();

  constructor(options: {
    auth: Auth;
    handleRequest: http.RequestListener;
    handleUpgrade: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void;
  }) {
    this.auth = options.auth;
    this.handleRequest = options.handleRequest;
    this.handleUpgrade = options.handleUpgrade;
  }

  /** Listen on exactly these addresses: start the new ones and stop the others. Those that failed before are tried
      again. Resolves when every one listens or has failed */
  apply(listeners: Listener[]): Promise<void> {
    this.applying = this.applying.then(() => this.doApply(listeners));
    return this.applying;
  }

  private async doApply(listeners: Listener[]) {
    const wanted = new Map(listeners.map(l => [getListenerHostHeader(l), l]));
    this.order = [...wanted.keys()];
    //Accept only the Host headers of the wanted ones from now on, before anything starts listening
    this.auth.setExtraHosts([...wanted.values()].flatMap(getHostHeaders));
    for (const [key, running] of [...this.running]) {
      if (!wanted.has(key) || running.state === "failed") {
        this.running.delete(key);
        await this.stopServer(running);
      }
    }
    await Promise.all([...wanted].filter(([key]) => !this.running.has(key)).map(([key, listener]) => this.start(key, listener)));
  }

  private start(key: string, listener: Listener): Promise<void> {
    const server = http.createServer(this.handleRequest);
    const running: Running = { listener, server, sockets: new Set, state: "listening" };
    this.running.set(key, running);
    //Kept to cut them off when the listener is removed: closing the server doesn't end its open connections
    server.on("connection", (socket: Socket) => {
      running.sockets.add(socket);
      socket.on("close", () => running.sockets.delete(socket));
    });
    server.on("upgrade", this.handleUpgrade);
    return new Promise(resolve => {
      server.once("error", e => {
        running.state = "failed";
        running.error = e.message;
        console.error(`Cannot listen on ${key}: ${e.message}`);
        server.close();
        resolve();
      });
      server.listen(listener.port, listener.host, () => {
        console.log(`  Also listening on http://${key}/`);
        resolve();
      });
    });
  }

  private stopServer(running: Running): Promise<void> {
    return new Promise(resolve => {
      if (running.state === "listening")
        console.log(`  No longer listening on http://${getListenerHostHeader(running.listener)}/`);
      for (const socket of running.sockets)
        socket.destroy();
      running.server.close(() => resolve());
      //close() doesn't call back for a server that didn't listen
      if (!running.server.listening)
        resolve();
    });
  }

  /** The state of every listener, once the last change has been applied */
  async getStatus(): Promise<ListenerStatus[]> {
    await this.applying;
    return this.order.map(key => this.running.get(key)).filter(running => running !== undefined)
      .map(({ listener, state, error }) => ({ ...listener, state, ...(error ? { error } : {}) }));
  }

  /** Stop all of them */
  async close() {
    await this.apply([]);
  }
}
