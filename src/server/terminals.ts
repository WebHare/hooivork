/* Runs the bash shells of terminal conversations.

   A terminal session is a log on disk, not a process: ~/.hooivork/workspaces/<workspace id>/terminals/<conversation id>/ holds
   - output.log  everything the shell wrote, append-only, including the shell integration escape codes
   - history     the session's bash history
   - meta.json   { running, cwd }
   A shell appends to the log while it runs. When it exits, or Hooivork stops or crashes, an end marker is appended
   and the session can be resumed later with a new shell on the same log.

   Restarting Hooivork ends all shells. That's why the UI is served by a separate Vite process during development
   (see vite.ts): changing the UI never restarts this process. */

import { accessSync, chmodSync, closeSync, constants as fsConstants, existsSync, openSync, readSync, renameSync, statSync, writeFileSync, writeSync } from "node:fs";
import { EventEmitter } from "node:events";
import { mkdir, readdir, readFile, rename, rm, writeFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as pty from "node-pty";
import { getWorkspaceDir, getTerminalDir, isValidConversationId, isValidWorkspaceId, paths } from "./config.ts";
import { toSnippet, type Attention } from "./attention.ts";
import { ShellTracker, type ShellEvents, type ShellState } from "./shellstate.ts";

/** A terminal is found by its workspace (whose folder holds its log) and its conversation id */
export interface TerminalRef {
  workspaceId: string;
  convId: string;
}

export interface TerminalStatus {
  convId: string;
  /** A shell is running */
  live: boolean;
  /** Last working directory reported by the shell */
  cwd: string;
  /** Size of the log in bytes */
  size: number;
  /** What the running shell is doing (see shellstate.ts). null if no shell is running */
  shell: ShellState | null;
}

export interface TerminalReadResult {
  /** Offset to pass to the next read */
  offset: number;
  data: string;
  live: boolean;
  /** Output before `offset` was skipped (the log was too large to replay, or the requested offset was beyond its end) */
  skipped: boolean;
}

/** Custom OSC (7775) marking where shells start and end, so the terminal page can show it in its command log */
const OSC_HOOIVORK = 7775;
/** Don't replay more than this when attaching to a long log */
const maxReplay = 4 * 1024 * 1024;
/** Maximum bytes per read */
const maxChunk = 1024 * 1024;

const rcFile = fileURLToPath(new URL("./bashrc.sh", import.meta.url));

interface SessionMeta {
  running: boolean;
  cwd: string;
}

interface LiveSession {
  key: string;
  ref: TerminalRef;
  dir: string;
  pty: pty.IPty;
  logFd: number;
  meta: SessionMeta;
  /** Tail of the previous output, to find OSC 7 sequences split over two chunks */
  carry: string;
  /** The shell was stopped by kill() or close() */
  stopReason: string;
  /** The terminal is in the alternate screen (eg. vim or less is running) */
  altScreen: boolean;
  /** What the shell is doing: running a command, waiting at the prompt, ... */
  tracker: ShellTracker;
}

/** Key of a terminal in our maps */
function getKey(ref: TerminalRef) {
  return `${ref.workspaceId}/${ref.convId}`;
}

function getSessionDir(ref: TerminalRef) {
  return getTerminalDir(ref.workspaceId, ref.convId); //also validates the ids, which arrive from the browser
}

async function readMeta(dir: string): Promise<SessionMeta> {
  try {
    return { running: false, cwd: "", ...JSON.parse(await readFile(path.join(dir, "meta.json"), "utf8")) };
  } catch {
    return { running: false, cwd: "" };
  }
}

async function writeMeta(dir: string, meta: SessionMeta) {
  const file = path.join(dir, "meta.json");
  await writeFile(file + ".tmp", JSON.stringify(meta));
  await rename(file + ".tmp", file);
}

/** Synchronous version, for when the service is shutting down */
function writeMetaSync(dir: string, meta: SessionMeta) {
  const file = path.join(dir, "meta.json");
  writeFileSync(file + ".tmp", JSON.stringify(meta));
  renameSync(file + ".tmp", file);
}

function getLogSize(dir: string) {
  try {
    return statSync(path.join(dir, "output.log")).size;
  } catch {
    return 0;
  }
}

function formatTime(date: Date) {
  return date.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

/** Text appended when a shell ends: reset whatever state the screen was left in (eg. a crashed vim) and draw a divider.
    Only leave the alternate screen if we're in it: leaving it also restores the cursor saved when entering it */
function endMarker(reason: string, at: Date, altScreen: boolean) {
  return `${altScreen ? "\x1b[?1049l" : ""}\x1b[0m\x1b[?25h\x1b]${OSC_HOOIVORK};end;${reason}\x07\r\n\x1b[2m──── ${reason} · ${formatTime(at)} ────\x1b[0m\r\n`;
}

/** Whether output switches to (true) or from (false) the alternate screen. null if it doesn't switch */
function findAltScreen(text: string): boolean | null {
  let state: boolean | null = null;
  // eslint-disable-next-line no-control-regex -- matching escape sequences is the point
  for (const match of text.matchAll(/\x1b\[\?(?:1049|1047|47)([hl])/g))
    state = match[1] === "h";
  return state;
}

/** Whether the log ends in the alternate screen, judged by its last 256KB */
function logEndsInAltScreen(dir: string) {
  const size = getLogSize(dir);
  const length = Math.min(size, 256 * 1024);
  if (!length)
    return false;
  const buf = Buffer.alloc(length);
  const fd = openSync(path.join(dir, "output.log"), "r");
  try {
    readSync(fd, buf, 0, length, size - length);
  } finally {
    closeSync(fd);
  }
  return findAltScreen(buf.toString("latin1")) ?? false;
}

function startMarker(resumed: boolean, at: Date) {
  return `\x1b]${OSC_HOOIVORK};start\x07` + (resumed ? `\x1b[2m──── new shell · ${formatTime(at)} ────\x1b[0m\r\n` : "");
}

function appendToLog(dir: string, text: string) {
  const fd = openSync(path.join(dir, "output.log"), "a");
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** The prebuilt spawn-helper of node-pty loses its execute bit when npm doesn't run node-pty's install scripts */
function ensureSpawnHelper() {
  try {
    const ptyDir = path.dirname(createRequire(import.meta.url).resolve("node-pty/package.json"));
    const helper = path.join(ptyDir, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
    if (!existsSync(helper))
      return;
    try {
      accessSync(helper, fsConstants.X_OK);
    } catch {
      chmodSync(helper, 0o755);
    }
  } catch (e) {
    console.error("Cannot check node-pty's spawn-helper", e);
  }
}

/** A clean environment for the shell, without whatever was set in the shell that started Hooivork (NODE_*, ...) */
function getShellEnv(dir: string, convId: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ["HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "SSH_AUTH_SOCK"])
    if (process.env[key])
      env[key] = process.env[key];
  const home = env.HOME ?? "";
  const paths = ["/opt/homebrew/bin", "/usr/local/bin", `${home}/.local/bin`, "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  env.PATH = [...new Set(paths)].join(":");
  env.SHELL = "/bin/bash";
  env.LANG ??= "en_US.UTF-8";
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  env.TERM_PROGRAM = "Hooivork";
  env.BASH_SILENCE_DEPRECATION_WARNING = "1";
  env.HOOIVORK_HISTFILE = path.join(dir, "history");
  env.HOOIVORK_TERMINAL = convId;
  return env;
}

/** Find the last OSC 7 (working directory) in the output */
function findCwd(text: string): string | null {
  let cwd: string | null = null;
  // eslint-disable-next-line no-control-regex -- matching escape sequences is the point
  for (const match of text.matchAll(/\x1b\]7;file:\/\/[^/\x07\x1b]*([^\x07\x1b]*)(?:\x07|\x1b\\)/g)) {
    try {
      cwd = decodeURIComponent(match[1]);
    } catch {
      cwd = match[1];
    }
  }
  return cwd;
}

/** Input that the terminal in the browser sends by itself, not the user: focus reports, and answers to queries for
    the cursor position, the device attributes and colors */
export function isAutomaticReply(data: string) {
  // eslint-disable-next-line no-control-regex -- matching escape sequences is the point
  return /^(?:\x1b\[[IO]|\x1b\[\d+;\d+R|\x1b\[[?>][\d;]*c|\x1b\][\d;]*rgb:[0-9a-fA-F/]*(?:\x07|\x1b\\))+$/.test(data);
}

/** Don't cut a UTF-8 character in two: if the bytes before `end` are an incomplete character, return its start */
export function alignToCharStart(buf: Buffer, end: number) {
  //find the lead byte of the last character before `end`
  let lead = end - 1;
  while (lead > 0 && end - lead < 4 && (buf[lead] & 0xC0) === 0x80)
    --lead;
  if (lead < 0)
    return end;
  const byte = buf[lead];
  const charLength = byte >= 0xF0 ? 4 : byte >= 0xE0 ? 3 : byte >= 0xC0 ? 2 : 1;
  return lead + charLength > end ? lead : end;
}

/** Emits "status" when a shell starts or ends, a command starts or ends or a program wants attention,
    "turnEnded" (workspaceId, convId) when a command ends or the shell exits by itself (the counterpart of a Claude turn
    ending, for unread.ts), and "attention" (workspaceId, convId, Attention) for those and when a program wants attention,
    for notifications */
export class TerminalRunner extends EventEmitter {
  private sessions = new Map<string, LiveSession>();
  /** Shells being started, so a second open() of the same terminal doesn't start another one */
  private starting = new Map<string, Promise<void>>();
  /** Readers waiting for output, per terminal key */
  private waiters = new Map<string, Set<() => void>>();
  /** More environment variables for a shell that starts, eg. CLAUDE_CONFIG_DIR for its workspace's Claude account
      (set by main.ts, see accounts.ts) */
  extraEnv: ((ref: TerminalRef) => Promise<Record<string, string>>) | null = null;

  /** Mark sessions whose shell was running when Hooivork stopped (eg. it crashed) as ended */
  async recoverSessions() {
    await mkdir(paths.workspacesDir, { recursive: true });
    for (const workspaceId of await readdir(paths.workspacesDir)) {
      if (!isValidWorkspaceId(workspaceId))
        continue;
      const terminalsDir = path.join(getWorkspaceDir(workspaceId), "terminals");
      for (const convId of await readdir(terminalsDir).catch(() => [])) {
        if (!isValidConversationId(convId))
          continue;
        const dir = path.join(terminalsDir, convId);
        const meta = await readMeta(dir);
        if (!meta.running)
          continue;
        let lastWrite = new Date;
        try {
          lastWrite = (await stat(path.join(dir, "output.log"))).mtime;
        } catch {
          //no log yet
        }
        appendToLog(dir, endMarker("disconnected", lastWrite, logEndsInAltScreen(dir)));
        await writeMeta(dir, { ...meta, running: false });
      }
    }
  }

  close() {
    for (const session of [...this.sessions.values()]) {
      session.stopReason = "Hooivork stopped";
      session.pty.kill("SIGHUP");
      //The exit handler may not get the chance to run anymore, so end the session right here
      this.endSession(session, null);
    }
  }

  private notify(key: string) {
    const waiting = this.waiters.get(key);
    if (!waiting)
      return;
    this.waiters.delete(key);
    for (const wake of waiting)
      wake();
  }

  private endSession(session: LiveSession, exitCode: number | null) {
    if (this.sessions.get(session.key) !== session)
      return; //already ended
    this.sessions.delete(session.key);
    const reason = session.stopReason || (exitCode ? `exited with code ${exitCode}` : "exited");
    try {
      writeSync(session.logFd, endMarker(reason, new Date, session.altScreen));
      closeSync(session.logFd);
      session.meta.running = false;
      writeMetaSync(session.dir, session.meta);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") //the terminal was removed
        console.error(`Cannot end terminal ${session.key}`, e);
    }
    this.notify(session.key);
    this.emit("status");
    if (!session.stopReason) { //it exited by itself, not because it was stopped or removed
      this.emit("turnEnded", session.ref.workspaceId, session.ref.convId);
      this.emit("attention", session.ref.workspaceId, session.ref.convId, { kind: "ended", text: exitCode ? `The shell exited with code ${exitCode}` : "The shell exited" } satisfies Attention);
    }
  }

  /** Emit "attention" when a command ended or a program wants attention */
  private attention(session: LiveSession, events: ShellEvents) {
    const { command, exitCode } = session.tracker.state;
    const what = toSnippet(command) || "The command";
    let attention: Attention | null = null;
    if (events.attention)
      attention = { kind: "input", text: `Needs your input: ${what}` };
    else if (events.ended)
      attention = exitCode ? { kind: "error", text: `Failed (exit ${exitCode}): ${what}` } : { kind: "done", text: `Finished: ${what}` };
    if (attention)
      this.emit("attention", session.ref.workspaceId, session.ref.convId, attention);
  }

  /** Start a shell for the session, unless one is running. `cwd` defaults to the last working directory */
  async open(ref: TerminalRef, options: { cwd?: string; cols?: number; rows?: number }): Promise<TerminalStatus> {
    const key = getKey(ref);
    if (!this.sessions.has(key)) {
      let starting = this.starting.get(key);
      if (!starting) {
        starting = this.start(ref, options).finally(() => this.starting.delete(key));
        this.starting.set(key, starting);
      }
      await starting;
    }
    return await this.getStatus(ref);
  }

  private async start(ref: TerminalRef, options: { cwd?: string; cols?: number; rows?: number }) {
    const dir = getSessionDir(ref);
    const key = getKey(ref);
    await mkdir(dir, { recursive: true });
    const meta = await readMeta(dir);
    const resumed = getLogSize(dir) > 0;
    const home = os.homedir();
    const wantedCwd = path.resolve(options.cwd || meta.cwd || home); //no trailing slash, or bash's \W is empty
    const cwd = existsSync(wantedCwd) ? wantedCwd : home;

    const extraEnv = await this.extraEnv?.(ref).catch(() => ({})) ?? {};
    ensureSpawnHelper();
    const shell = pty.spawn("/bin/bash", ["--rcfile", rcFile, "-i"], {
      name: "xterm-256color",
      cols: Math.max(options.cols || 120, 20),
      rows: Math.max(options.rows || 30, 5),
      cwd,
      env: { ...getShellEnv(dir, ref.convId), ...extraEnv }
    });

    const session: LiveSession = { key, ref: { workspaceId: ref.workspaceId, convId: ref.convId }, dir, pty: shell, logFd: openSync(path.join(dir, "output.log"), "a"), meta: { running: true, cwd }, carry: "", stopReason: "", altScreen: false, tracker: new ShellTracker };
    this.sessions.set(key, session);
    writeSync(session.logFd, startMarker(resumed, new Date));
    await writeMeta(dir, session.meta);

    shell.onData(data => {
      if (this.sessions.get(key) !== session)
        return;
      writeSync(session.logFd, data);
      session.altScreen = findAltScreen(session.carry + data) ?? session.altScreen;
      const newCwd = findCwd(session.carry + data);
      session.carry = data.slice(-1024);
      if (newCwd && newCwd !== session.meta.cwd) {
        session.meta.cwd = newCwd;
        void writeMeta(dir, session.meta).catch(() => { });
      }
      this.notify(key);
      const events = session.tracker.feed(data);
      if (events.started || events.ended || events.attention)
        this.emit("status");
      if (events.ended)
        this.emit("turnEnded", ref.workspaceId, ref.convId);
      this.attention(session, events);
    });
    shell.onExit(({ exitCode }) => this.endSession(session, exitCode));
    this.notify(key);
    this.emit("status");
  }

  /** Read output from `offset` (-1: the tail of the log). Waits up to `waitMs` when there is no new output */
  async read(ref: TerminalRef, offset: number, waitMs: number): Promise<TerminalReadResult> {
    const dir = getSessionDir(ref);
    const key = getKey(ref);
    let size = getLogSize(dir);
    if (offset >= 0 && offset >= size && waitMs > 0) {
      //Nothing new: wait for output, or for the shell to start or end
      await new Promise<void>(resolve => {
        const timer = setTimeout(done, Math.min(waitMs, 25_000));
        const waiting = this.waiters.get(key) ?? new Set;
        this.waiters.set(key, waiting);
        waiting.add(done);
        function done() {
          clearTimeout(timer);
          waiting.delete(done);
          resolve();
        }
      });
      size = getLogSize(dir);
    }

    const live = this.sessions.has(key);
    let skipped = false;
    let start = offset;
    if (start < 0 || start > size) {
      //Attach: replay the tail of the log. A log that was truncated or replaced also starts over
      skipped = start > size || size > maxReplay;
      start = Math.max(0, size - maxReplay);
    }
    if (start >= size)
      return { offset: size, data: "", live, skipped };

    const length = Math.min(size - start, maxChunk);
    const buf = Buffer.alloc(length);
    const fd = openSync(path.join(dir, "output.log"), "r");
    let bytesRead;
    try {
      bytesRead = readSync(fd, buf, 0, length, start);
    } finally {
      closeSync(fd);
    }

    let begin = 0;
    if (skipped && start > 0) { //we jumped into the middle of the log: start at a line
      const newline = buf.indexOf(10);
      begin = newline >= 0 && newline < bytesRead ? newline + 1 : 0;
    }
    const end = start + bytesRead < size ? alignToCharStart(buf, bytesRead) : bytesRead;
    return { offset: start + end, data: buf.toString("utf8", begin, end), live, skipped };
  }

  write(ref: TerminalRef, data: string) {
    const session = this.sessions.get(getKey(ref));
    if (!session)
      return;
    session.pty.write(data);
    if (!isAutomaticReply(data) && session.tracker.clearAttention()) //the user answered whatever wanted attention
      this.emit("status");
  }

  resize(ref: TerminalRef, cols: number, rows: number) {
    if (cols >= 2 && rows >= 1)
      this.sessions.get(getKey(ref))?.pty.resize(Math.floor(cols), Math.floor(rows));
  }

  /** Stop the shell (the log stays) */
  kill(ref: TerminalRef) {
    const session = this.sessions.get(getKey(ref));
    if (!session)
      return false;
    session.stopReason = "stopped";
    session.pty.kill("SIGHUP");
    return true;
  }

  /** Stop the shell and delete the terminal's log */
  async remove(ref: TerminalRef) {
    const dir = getSessionDir(ref);
    const session = this.sessions.get(getKey(ref));
    if (session) {
      session.stopReason = "removed";
      session.pty.kill("SIGHUP");
      this.endSession(session, null);
    }
    await rm(dir, { recursive: true, force: true });
  }

  /** Whether the terminal's shell runs (or is being started). Its log and history are written in its folder then */
  isRunning(ref: TerminalRef) {
    const key = getKey(ref);
    return this.sessions.has(key) || this.starting.has(key);
  }

  /** Stop all shells of a workspace */
  killWorkspace(workspaceId: string) {
    for (const session of [...this.sessions.values()]) {
      if (session.key.startsWith(`${workspaceId}/`)) {
        session.stopReason = "removed";
        session.pty.kill("SIGHUP");
        this.endSession(session, null);
      }
    }
  }

  async getStatus(ref: TerminalRef): Promise<TerminalStatus> {
    const dir = getSessionDir(ref);
    const session = this.sessions.get(getKey(ref));
    return {
      convId: ref.convId,
      live: Boolean(session),
      cwd: session?.meta.cwd ?? (await readMeta(dir)).cwd,
      size: getLogSize(dir),
      shell: session ? { ...session.tracker.state } : null
    };
  }
}
