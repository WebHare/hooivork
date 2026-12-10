/* One terminal in the browser: xterm.js showing the output the backend pushes over the WebSocket (see
   shared/protocol.ts), and sending what is typed.

   This is plain DOM code, React only provides the elements (TerminalPane.tsx). The shell integration codes in the
   output (OSC 133, OSC 633;E, see server/bashrc.sh) drive the command log in the sidebar: each entry is anchored to
   an xterm marker, and clicking it scrolls to the command and selects its output. The log is rebuilt the same way
   when the output is replayed after attaching. */

import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type IMarker } from "@xterm/xterm";
import type { ServerMessage, TermDataMessage } from "../../shared/protocol.ts";
import { socket } from "../socket.ts";

export interface TerminalElements {
  commands: HTMLElement;
  banner: HTMLElement;
  bannerText: HTMLElement;
  resume: HTMLButtonElement;
  screen: HTMLElement;
}

interface CommandEntry {
  command: string;
  /** The line with the prompt and the command */
  start: IMarker;
  /** The line with the next prompt */
  end: IMarker | null;
  state: "running" | "done" | "interrupted";
  exitCode: number | null;
}

let lastAttachId = 0;

function decodeCommand(text: string) {
  return text.replace(/\\(x[0-9a-fA-F]{2}|\\)/g, (_, esc: string) => esc === "\\" ? "\\" : String.fromCharCode(parseInt(esc.slice(1), 16)));
}

export class TerminalSession {
  readonly workspaceId: string;
  readonly convId: string;
  private ui: TerminalElements;
  private term: Terminal;
  private fit = new FitAddon;
  /** Where we are in the terminal's log. -1: nothing received yet */
  private offset = -1;
  /** Identifies our current attach, see the protocol */
  private attachId = 0;
  /** Output before this offset existed when we attached: it's replayed, not live */
  private replayUntil = 0;
  /** Number of replayed chunks xterm.js is still parsing */
  private replaying = 0;
  private live = false;
  private connected = false;
  /** An archived terminal is read-only: its shell is not resumed */
  private archived: boolean;
  private closed = false;
  private commands: CommandEntry[] = [];
  private pendingCommand = "";
  private promptMarker: IMarker | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | undefined;
  private renderQueued = false;
  private resizeObserver: ResizeObserver;
  private cleanup: Array<() => void> = [];

  constructor(ui: TerminalElements, workspaceId: string, convId: string, archived: boolean) {
    this.ui = ui;
    this.archived = archived;
    this.workspaceId = workspaceId;
    this.convId = convId;
    this.term = new Terminal({
      scrollback: 100_000,
      fontFamily: "Menlo, Monaco, 'SF Mono', monospace",
      fontSize: 13,
      cursorBlink: true,
      allowProposedApi: true,
      macOptionIsMeta: true,
      theme: { background: "#1e1e1e", foreground: "#d4d4d4", selectionBackground: "#264f78" }
    });
    this.term.loadAddon(this.fit);
    ui.screen.replaceChildren();
    ui.commands.replaceChildren();
    this.term.open(ui.screen);
    this.fit.fit();
    this.registerShellIntegration();

    this.term.onData(data => this.onInput(data));
    this.term.onResize(() => this.scheduleResize());
    this.resizeObserver = new ResizeObserver(() => {
      if (ui.screen.clientWidth && ui.screen.clientHeight)
        this.fit.fit();
    });
    this.resizeObserver.observe(ui.screen);
    ui.resume.onclick = () => this.resume();

    this.cleanup.push(socket.subscribe(msg => this.onMessage(msg)));
    this.cleanup.push(socket.onConnection(connected => connected ? this.attach() : this.setState(this.live, false)));
    this.setState(false, socket.connected);
    if (socket.connected)
      this.attach();
    this.term.focus();
  }

  dispose() {
    this.closed = true;
    for (const stop of this.cleanup)
      stop();
    socket.send({ type: "term.attach", terminal: null });
    clearTimeout(this.resizeTimer);
    this.resizeObserver.disconnect();
    this.term.dispose();
    this.ui.screen.replaceChildren();
    this.ui.commands.replaceChildren();
  }

  /** Ask the backend for the output from where we are. Also used to continue after reconnecting */
  private attach() {
    this.attachId = ++lastAttachId;
    socket.send({ type: "term.attach", terminal: { workspaceId: this.workspaceId, convId: this.convId, offset: this.offset, attachId: this.attachId } });
  }

  private onMessage(msg: ServerMessage) {
    if (this.closed || (msg.type !== "term.data" && msg.type !== "term.error") || msg.attachId !== this.attachId)
      return;
    if (msg.type === "term.error")
      this.ui.bannerText.textContent = msg.message;
    else
      this.onOutput(msg);
  }

  private onOutput(result: TermDataMessage) {
    if (result.skipped && this.offset >= 0) { //the log was replaced, start over
      this.term.reset();
      this.commands = [];
    }
    if (result.skipped && result.offset > 0)
      this.term.write("\x1b[2m(earlier output not shown)\x1b[0m\r\n");
    if (result.replayUntil !== null)
      this.replayUntil = result.replayUntil;
    if (result.data) {
      if (this.offset < 0 || this.offset < this.replayUntil) {
        //Replayed output. xterm.js parses it asynchronously, onInput drops what it sends until it's done
        ++this.replaying;
        this.term.write(result.data, () => --this.replaying);
      } else {
        this.term.write(result.data);
      }
    }
    this.offset = result.offset;
    if (result.live && !this.live)
      this.scheduleResize(); //the shell may have been started with another size than ours
    this.setState(result.live, true);
  }

  private registerShellIntegration() {
    const parser = this.term.parser;
    parser.registerOscHandler(633, data => {
      if (data.startsWith("E;"))
        this.pendingCommand = decodeCommand(data.slice(2));
      return true;
    });
    parser.registerOscHandler(133, data => {
      const [code, arg] = data.split(";");
      switch (code) {
        case "A": //prompt starts: the previous command's output ends here
          this.endCommand(null);
          break;
        case "B": //prompt printed, the user types the command on this line
          this.promptMarker?.dispose();
          this.promptMarker = this.term.registerMarker(0) ?? null;
          break;
        case "C": //command entered, output starts
          if (this.promptMarker) {
            this.commands.push({ command: this.pendingCommand.trim(), start: this.promptMarker, end: null, state: "running", exitCode: null });
            this.promptMarker = null;
          }
          this.pendingCommand = "";
          break;
        case "D": //command finished
          this.endCommand(arg ? parseInt(arg) : null, true);
          break;
      }
      this.queueRender();
      return true;
    });
    parser.registerOscHandler(7775, data => { //start and end of a shell, written by server/terminals.ts
      if (data.startsWith("end;")) {
        const running = this.commands.at(-1);
        if (running?.state === "running") {
          running.state = "interrupted";
          running.end = this.term.registerMarker(0) ?? null;
        }
        this.promptMarker = null;
      }
      this.queueRender();
      return true;
    });
  }

  private endCommand(exitCode: number | null, hasExitCode = false) {
    const last = this.commands.at(-1);
    if (!last || last.state !== "running")
      return;
    if (hasExitCode) {
      last.exitCode = exitCode;
      last.state = "done";
    }
    last.end ??= this.term.registerMarker(0) ?? null;
  }

  private queueRender() {
    if (this.renderQueued)
      return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.renderCommands();
    });
  }

  private renderCommands() {
    if (this.closed)
      return;
    const list = this.ui.commands;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.replaceChildren(...this.commands.map((entry, idx) => {
      const item = document.createElement("li");
      item.className = "term__command";
      item.classList.toggle("term__command--gone", entry.start.isDisposed);
      item.classList.toggle("term__command--failed", Boolean(entry.exitCode));
      item.classList.toggle("term__command--running", entry.state === "running");
      item.classList.toggle("term__command--interrupted", entry.state === "interrupted");
      item.title = entry.start.isDisposed ? "No longer in the scrollback"
        : entry.state === "running" ? "Running"
          : entry.state === "interrupted" ? "Interrupted"
            : `Exit code ${entry.exitCode ?? "?"}`;
      const text = document.createElement("span");
      text.className = "term__commandtext";
      text.textContent = entry.command || "(command)";
      const status = document.createElement("span");
      status.className = "term__commandstatus";
      status.textContent = entry.state === "running" ? "…" : entry.state === "interrupted" ? "✕" : entry.exitCode ? String(entry.exitCode) : "";
      item.append(text, status);
      item.onclick = () => this.jumpTo(idx);
      return item;
    }));
    if (atBottom)
      list.scrollTop = list.scrollHeight;
  }

  /** Scroll to a command and select its output, like Terminal.app's marks */
  private jumpTo(idx: number) {
    const entry = this.commands[idx];
    if (!entry || entry.start.isDisposed)
      return;
    const startLine = entry.start.line;
    const endLine = entry.end && !entry.end.isDisposed ? entry.end.line - 1 : this.term.buffer.active.length - 1;
    this.term.scrollToLine(Math.max(0, startLine - 1));
    if (endLine > startLine)
      this.term.selectLines(startLine + 1, endLine);
    else
      this.term.selectLines(startLine, startLine);
  }

  private setState(live: boolean, connected: boolean) {
    this.live = live;
    this.connected = connected;
    this.ui.banner.hidden = live && connected;
    this.ui.bannerText.textContent = !connected ? "Disconnected, reconnecting…"
      : this.archived ? "This terminal is archived, and read-only. Unarchive it to start a new shell in it."
      : "The shell has ended. Resume to start a new shell in this terminal (or press Enter).";
    this.ui.resume.hidden = !connected || live || this.archived;
  }

  /** The terminal was archived or unarchived: an archived one can't be resumed */
  setArchived(archived: boolean) {
    if (archived === this.archived)
      return;
    this.archived = archived;
    this.setState(this.live, this.connected);
  }

  /** Start a new shell on this terminal's log */
  private resume() {
    if (!this.connected || this.live || this.archived)
      return;
    socket.send({ type: "term.open", cols: this.term.cols, rows: this.term.rows });
    this.term.focus();
  }

  private onInput(data: string) {
    /* Replayed output contains the terminal queries of earlier programs (cursor position, device attributes, colors).
       xterm.js answers them again through onData, and the shell would get those answers as typed input. This also
       drops keys typed during the replay, xterm.js doesn't tell us which data is an answer */
    if (this.replaying || !this.connected)
      return;
    if (!this.live) {
      if (data.includes("\r"))
        this.resume();
      return;
    }
    socket.send({ type: "term.input", data });
  }

  private scheduleResize() {
    clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      if (this.live && this.connected && !this.closed)
        socket.send({ type: "term.resize", cols: this.term.cols, rows: this.term.rows });
    }, 150);
  }
}
