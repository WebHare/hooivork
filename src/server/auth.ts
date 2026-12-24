/* Access control. Hooivork gives whoever can reach it a shell as you, so:
   - it listens on a loopback address only (see config.ts), and on the extra listeners you add (see listeners.ts)
   - every request needs the access token, which is created on first start and kept in ~/.hooivork/token. Opening
     the URL printed at startup (/?token=...) stores it in a cookie
   - another device can be paired instead (see devices.ts): it gets a session of its own in another cookie, so the
     access token doesn't have to leave this computer
   - the Host and Origin headers must be ours, so a web page on another site can't reach us through the browser
     (DNS rebinding, cross-site requests) */

import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import type { PairedDevice } from "../shared/devices.ts";
import { paths } from "./config.ts";
import type { Devices } from "./devices.ts";

export async function loadToken(): Promise<string> {
  try {
    const token = (await readFile(paths.token, "utf8")).trim();
    if (token.length >= 32)
      return token;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      throw e;
  }
  const token = randomBytes(32).toString("base64url");
  await writeFile(paths.token, token + "\n", { mode: 0o600 });
  await chmod(paths.token, 0o600);
  return token;
}

function isSame(a: string, b: string) {
  const bufA = Buffer.from(a), bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export class Auth {
  private token: string;
  private allowedHosts: Set<string>;
  /** The Host headers of the extra listeners (see listeners.ts) */
  private extraHosts = new Set<string>();
  /** Browsers don't separate cookies by port, so each instance (eg. a test instance next to the real one) needs its own name */
  private cookieName: string;
  /** The cookie with the session of a paired device (see devices.ts) */
  private deviceCookieName: string;

  constructor(token: string, host: string, port: number) {
    this.token = token;
    this.cookieName = `hooivork_token_${port}`;
    this.deviceCookieName = `hooivork_device_${port}`;
    this.allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, `${host}:${port}`]);
  }

  /** Also accept these Host headers (eg. "arnold.local:7800"): those of the extra listeners. Replaces the previous
      ones */
  setExtraHosts(hosts: string[]) {
    this.extraHosts = new Set(hosts.map(host => host.toLowerCase()));
  }

  private isAllowedHost(host: string) {
    host = host.toLowerCase();
    return this.allowedHosts.has(host) || this.extraHosts.has(host);
  }

  /** Is this request addressed to us, and not sent by a page of another site? */
  isOurs(req: IncomingMessage) {
    if (!this.isAllowedHost(req.headers.host ?? ""))
      return false;
    const origin = req.headers.origin;
    if (!origin)
      return true;
    try {
      return this.isAllowedHost(new URL(origin).host);
    } catch {
      return false;
    }
  }

  isValidToken(token: string | null | undefined) {
    return Boolean(token) && isSame(token!, this.token);
  }

  private getCookies(req: IncomingMessage, cookieName: string): string[] {
    const values: string[] = [];
    for (const part of (req.headers.cookie ?? "").split(";")) {
      const [name, ...value] = part.trim().split("=");
      if (name === cookieName)
        values.push(value.join("="));
    }
    return values;
  }

  /** Does the request have the cookie with the access token? */
  hasValidCookie(req: IncomingMessage) {
    return this.getCookies(req, this.cookieName).some(value => this.isValidToken(value));
  }

  /** The session of a paired device that the request carries, "" if none. Whether it is valid is up to devices.ts */
  getDeviceSession(req: IncomingMessage): string {
    return this.getCookies(req, this.deviceCookieName)[0] ?? "";
  }

  /** The Set-Cookie header that gives a paired device its session */
  getDeviceCookieHeader(session: string) {
    return `${this.deviceCookieName}=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`;
  }

  getToken() {
    return this.token;
  }

  /** The Host headers we answer to, lower case */
  getHosts() {
    return [...this.allowedHosts, ...this.extraHosts].map(host => host.toLowerCase());
  }

  getCookieHeader() {
    return `${this.cookieName}=${this.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`;
  }
}

/** Who a request is from: a browser that has the access token ("local"), or a paired device */
export type Session = { kind: "local" } | { kind: "device"; device: PairedDevice };

/** Who this request is from, null when it has neither the access token nor a paired device's session. The caller
    checks isOurs first */
export async function getSession(auth: Auth, devices: Devices | undefined, req: IncomingMessage): Promise<Session | null> {
  if (auth.hasValidCookie(req))
    return { kind: "local" };
  const session = auth.getDeviceSession(req);
  const device = session && devices ? await devices.authenticate(session, req.socket?.remoteAddress ?? "") : null;
  return device ? { kind: "device", device } : null;
}
