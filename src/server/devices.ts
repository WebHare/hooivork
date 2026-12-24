/* Paired devices: another device (eg. a phone) gets access by pairing instead of with the access token, which never
   leaves this computer that way. See "Paired devices" in doc/architecture.md.

   Pairing:
   1. A local session asks for a pairing code (startPairing). The UI shows it in a QR code, as the fragment of the
      address of the pairing page. It works once, for a short time.
   2. The device opens that page, which hands in the code (redeem). That makes a pairing request with a number of
      three digits, shown on the device and, with Allow and Deny, in the local UI.
   3. After Allow (answer), the device collects its session (collect): a secret of its own, of which only a hash is
      stored (~/.hooivork/devices.yml).

   A device's session ends when it is revoked, or wasn't used for `sessionLifetime`. */

import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmod, readFile, rename, writeFile } from "node:fs/promises";
import * as YAML from "yaml";
import type { PairedDevice, PairingRequest, PairingStart } from "../shared/devices.ts";
import { paths } from "./config.ts";

/** How long a pairing code can be used, and how long a pairing request waits for its answer */
export const pairingCodeLifetime = 2 * 60_000;
export const pairingRequestLifetime = 2 * 60_000;
/** A device that wasn't seen for this long has to pair again */
export const sessionLifetime = 90 * 24 * 3600_000;
/** Don't write the file for every request of a device: only when the stored time is this old */
const lastSeenInterval = 10 * 60_000;
/** More wrong pairing codes than this within a minute: refuse them all for the rest of it */
const maxFailuresPerMinute = 10;

interface StoredDevice extends PairedDevice {
  /** The SHA-256 of the session's secret, hex */
  secretHash: string;
}

interface Request extends PairingRequest {
  /** What the device proves itself with when it collects the answer */
  secret: string;
  state: "pending" | "allowed" | "denied";
  /** Called when the state changes or the request expires */
  waiters: Set<() => void>;
  timer: ReturnType<typeof setTimeout>;
}

/** What a device gets when it asks for the answer to its pairing request */
export type PairingAnswer =
  | { state: "pending" | "denied" | "expired" }
  /** `session`: the value of its session cookie */
  | { state: "allowed"; session: string };

const idPattern = /^[0-9a-f]{16}$/;

function hash(secret: string) {
  return createHash("sha256").update(secret).digest();
}

function isSame(a: string, b: string) {
  const bufA = Buffer.from(a), bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/** What a device is, as far as its User-Agent header says: eg. "iPhone (Safari)" */
export function describeUserAgent(userAgent: string | undefined): string {
  const ua = String(userAgent ?? "").slice(0, 500);
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Macintosh|Mac OS X/.test(ua) ? "Mac"
    : /Windows/.test(ua) ? "Windows" : /Linux|X11/.test(ua) ? "Linux" : "";
  //Order matters: Edge also says Chrome, and Chrome also says Safari
  const browser = /Edg(e|A|iOS)?\//.test(ua) ? "Edge" : /Firefox\/|FxiOS\//.test(ua) ? "Firefox" : /Chrome\/|CriOS\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari" : "";
  if (device && browser)
    return `${device} (${browser})`;
  return device || browser || "Unknown device";
}

/** Emits "requests" when the pairing requests changed, "changed" when the paired devices did, and "revoked" (the
    device's id) when a device lost its access */
export class Devices extends EventEmitter {
  private devices: StoredDevice[] | null = null;
  private writing: Promise<void> = Promise.resolve();
  private code: { value: string; expires: number } | null = null;
  private requests = new Map<string, Request>();
  /** When wrong pairing codes were handed in, for the limit */
  private failures: number[] = [];

  private async load(): Promise<StoredDevice[]> {
    if (this.devices)
      return this.devices;
    let stored: unknown;
    try {
      stored = (YAML.parse(await readFile(paths.devices, "utf8")) as { devices?: unknown } | null)?.devices;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        throw e;
    }
    //Another call may have loaded them meanwhile
    this.devices ??= (Array.isArray(stored) ? stored as Array<Partial<StoredDevice> | null> : []).flatMap(item => {
      if (typeof item?.id !== "string" || !idPattern.test(item.id) || typeof item.secretHash !== "string" || !/^[0-9a-f]{64}$/.test(item.secretHash))
        return [];
      const created = typeof item.created === "string" ? item.created : new Date().toISOString();
      return [{
        id: item.id,
        name: typeof item.name === "string" ? item.name : "Unknown device",
        created,
        lastSeen: typeof item.lastSeen === "string" ? item.lastSeen : created,
        lastAddress: typeof item.lastAddress === "string" ? item.lastAddress : "",
        secretHash: item.secretHash
      }];
    });
    return this.devices;
  }

  private save(): Promise<void> {
    const run = this.writing.then(async () => {
      const tmp = paths.devices + ".tmp";
      await writeFile(tmp, YAML.stringify({ devices: this.devices ?? [] }), { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, paths.devices); //atomic replace
    });
    this.writing = run.catch(() => { });
    return run;
  }

  /** The paired devices, the one seen last first */
  async list(): Promise<PairedDevice[]> {
    return (await this.load()).map(({ secretHash: _, ...device }) => device).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  }

  /** The device this session cookie value belongs to, null if there is none (anymore). Notes that it was seen */
  async authenticate(session: string | null | undefined, address = ""): Promise<PairedDevice | null> {
    const [id, secret, ...rest] = String(session ?? "").split(".");
    if (!idPattern.test(id) || !secret || rest.length)
      return null;
    const devices = await this.load();
    const device = devices.find(d => d.id === id);
    if (!device || !timingSafeEqual(hash(secret), Buffer.from(device.secretHash, "hex")))
      return null;
    const now = Date.now();
    if (now - Date.parse(device.lastSeen) > sessionLifetime) {
      await this.revoke(id);
      return null;
    }
    if (now - Date.parse(device.lastSeen) > lastSeenInterval || (address && address !== device.lastAddress)) {
      device.lastSeen = new Date(now).toISOString();
      device.lastAddress = address || device.lastAddress;
      this.save().catch((e: Error) => console.error(`Cannot store the paired devices: ${e.message}`));
      this.emit("changed");
    }
    return device;
  }

  /** Take a device's access away. Returns whether it was paired */
  async revoke(id: string): Promise<boolean> {
    const devices = await this.load();
    const index = devices.findIndex(d => d.id === id);
    if (index < 0)
      return false;
    devices.splice(index, 1);
    await this.save();
    this.emit("revoked", id);
    this.emit("changed");
    return true;
  }

  /** Take the access of every device away */
  async revokeAll() {
    for (const device of [...await this.load()])
      await this.revoke(device.id);
  }

  /** Make a pairing code. An earlier one that wasn't used stops working */
  startPairing(): PairingStart {
    this.code = { value: randomBytes(16).toString("base64url"), expires: Date.now() + pairingCodeLifetime };
    return { code: this.code.value, expires: new Date(this.code.expires).toISOString() };
  }

  /** The pairing code isn't shown anymore: it stops working */
  cancelPairing() {
    this.code = null;
  }

  /** May a pairing code be handed in now? Not after too many wrong ones */
  private isLimited() {
    const since = Date.now() - 60_000;
    this.failures = this.failures.filter(time => time > since);
    return this.failures.length >= maxFailuresPerMinute;
  }

  /** A device hands in the pairing code: that uses it up and makes a pairing request, which the device shows the
      number of. Throws when the code isn't valid (anymore) */
  redeem(code: unknown, from: { userAgent?: string; address?: string }): { request: string; secret: string; number: string } {
    if (this.isLimited())
      throw new Error("Too many attempts. Try again in a minute.");
    const current = this.code;
    if (typeof code !== "string" || !current || current.expires < Date.now() || !isSame(code, current.value)) {
      this.failures.push(Date.now());
      throw new Error("This code isn't valid anymore. Show a new QR code in Hooivork and scan that.");
    }
    this.code = null;

    const taken = new Set([...this.requests.values()].map(r => r.number));
    let number: string;
    do
      number = String(randomInt(1000)).padStart(3, "0");
    while (taken.has(number));
    const id = randomBytes(8).toString("hex");
    const request: Request = {
      id,
      number,
      name: describeUserAgent(from.userAgent),
      address: from.address ?? "",
      expires: new Date(Date.now() + pairingRequestLifetime).toISOString(),
      secret: randomBytes(32).toString("base64url"),
      state: "pending",
      waiters: new Set,
      timer: setTimeout(() => this.dropRequest(id), pairingRequestLifetime)
    };
    request.timer.unref();
    this.requests.set(id, request);
    this.emit("requests");
    return { request: id, secret: request.secret, number };
  }

  private dropRequest(id: string) {
    const request = this.requests.get(id);
    if (!request)
      return;
    this.requests.delete(id);
    clearTimeout(request.timer);
    for (const waiter of [...request.waiters])
      waiter();
    this.emit("requests");
  }

  /** The pairing requests that wait for Allow or Deny */
  getRequests(): PairingRequest[] {
    return [...this.requests.values()].filter(r => r.state === "pending")
      .map(({ id, number, name, address, expires }) => ({ id, number, name, address, expires }));
  }

  /** Allow or deny a pairing request. Returns false when it is gone (expired, or answered already) */
  answer(id: string, allow: boolean): boolean {
    const request = this.requests.get(id);
    if (request?.state !== "pending")
      return false;
    request.state = allow ? "allowed" : "denied";
    for (const waiter of [...request.waiters])
      waiter();
    this.emit("requests");
    return true;
  }

  /** The device asks for the answer to its pairing request, and waits up to `waitMs` for it. Once it is allowed,
      this pairs the device and gives its session: only once */
  async collect(id: unknown, secret: unknown, waitMs = 0): Promise<PairingAnswer> {
    const find = () => {
      const request = typeof id === "string" ? this.requests.get(id) : undefined;
      return request && typeof secret === "string" && isSame(secret, request.secret) ? request : undefined;
    };
    let request = find();
    if (request?.state === "pending" && waitMs > 0) {
      const waiting = request;
      await new Promise<void>(resolve => {
        const done = () => {
          clearTimeout(timer);
          waiting.waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, waitMs);
        waiting.waiters.add(done);
      });
      request = find();
    }
    if (!request)
      return { state: "expired" };
    if (request.state === "pending")
      return { state: "pending" };

    const { state, name, address } = request;
    this.dropRequest(request.id);
    if (state === "denied")
      return { state };
    const deviceSecret = randomBytes(32).toString("base64url");
    const now = new Date().toISOString();
    const device: StoredDevice = { id: randomBytes(8).toString("hex"), name, created: now, lastSeen: now, lastAddress: address, secretHash: hash(deviceSecret).toString("hex") };
    (await this.load()).push(device);
    await this.save();
    this.emit("changed");
    return { state: "allowed", session: `${device.id}.${deviceSecret}` };
  }

  /** Forget the pairing code and the requests (their timers) */
  close() {
    this.code = null;
    for (const id of [...this.requests.keys()])
      this.dropRequest(id);
  }
}
