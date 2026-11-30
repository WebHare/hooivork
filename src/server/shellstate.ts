/* Follows what a shell is doing from its output, for the terminal's status: the shell integration codes that
   bashrc.sh writes (see doc/terminals.md), and the bell and notifications programs use to ask for attention.

   - OSC 633;E;<command>  the command line of the command that is about to run
   - OSC 133;C            a command starts
   - OSC 133;D;<exit>     it finished
   - BEL, OSC 9;<text>, OSC 777;notify;...  a program wants attention. Only counted while a command runs: at the
     prompt, bash itself rings the bell (eg. when tab completion finds nothing) */

export interface ShellState {
  /** The command line of the running or last command */
  command: string;
  /** A command is running */
  running: boolean;
  /** Exit code of the last command, null while it runs or if there was none */
  exitCode: number | null;
  /** A program rang the bell or sent a notification. Cleared when the user types, or the command ends */
  attention: boolean;
}

export interface ShellEvents {
  started: boolean;
  ended: boolean;
  attention: boolean;
}

/** An escape sequence split over two chunks is kept until the next one, but not forever */
const maxPending = 8192;

/** Undo the escaping of the command line in OSC 633;E (as VS Code does it, see bashrc.sh) */
function unescapeCommand(text: string) {
  return text.replace(/\\(\\|x([0-9a-fA-F]{2}))/g, (_match, what: string, hex?: string) => hex ? String.fromCharCode(parseInt(hex, 16)) : what);
}

export class ShellTracker {
  state: ShellState = { command: "", running: false, exitCode: null, attention: false };
  private pending = "";

  /** Follow the next chunk of output. Returns what happened in it */
  feed(data: string): ShellEvents {
    const events: ShellEvents = { started: false, ended: false, attention: false };
    const text = this.pending + data;
    this.pending = "";
    let pos = 0;
    for (;;) {
      const esc = text.indexOf("\x1b", pos);
      const bel = text.indexOf("\x07", pos);
      if (bel >= 0 && (esc < 0 || bel < esc)) { //a bell by itself
        this.wantAttention(events);
        pos = bel + 1;
        continue;
      }
      if (esc < 0)
        break;
      if (esc + 1 >= text.length) { //maybe the start of an OSC
        this.pending = "\x1b";
        break;
      }
      if (text[esc + 1] !== "]") { //another escape sequence: none of them contain a BEL we care about
        pos = esc + 1;
        continue;
      }
      const bodyStart = esc + 2;
      const belEnd = text.indexOf("\x07", bodyStart);
      const stEnd = text.indexOf("\x1b\\", bodyStart);
      const end = belEnd >= 0 && (stEnd < 0 || belEnd < stEnd) ? belEnd : stEnd;
      if (end < 0) { //the OSC continues in the next chunk
        if (text.length - esc <= maxPending)
          this.pending = text.slice(esc);
        break;
      }
      this.handleOSC(text.slice(bodyStart, end), events);
      pos = end + (end === belEnd ? 1 : 2);
    }
    return events;
  }

  /** The user typed something: they've seen what wanted attention */
  clearAttention() {
    const had = this.state.attention;
    this.state.attention = false;
    return had;
  }

  private wantAttention(events: ShellEvents) {
    if (!this.state.running)
      return;
    if (!this.state.attention)
      events.attention = true;
    this.state.attention = true;
  }

  private handleOSC(body: string, events: ShellEvents) {
    if (body.startsWith("633;E;")) {
      this.state.command = unescapeCommand(body.slice(6));
    } else if (body === "133;C") {
      this.state = { ...this.state, running: true, exitCode: null, attention: false };
      events.started = true;
    } else if (body === "133;D" || body.startsWith("133;D;")) {
      if (!this.state.running)
        return;
      const code = Number(body.slice(6));
      this.state = { ...this.state, running: false, exitCode: Number.isInteger(code) && body.length > 6 ? code : null, attention: false };
      events.ended = true;
    } else if ((body.startsWith("9;") && !body.startsWith("9;4;")) || body.startsWith("777;notify;")) { //9;4 is a progress bar
      this.wantAttention(events);
    }
  }
}
