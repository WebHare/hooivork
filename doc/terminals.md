# Terminals

A terminal conversation is a bash shell (Apple's `/bin/bash` 3.2) in the browser. Next to the terminal is a log of
the commands entered; clicking one scrolls to it and selects its output.

A terminal is its recorded output, not a process. Its folder `~/.hooivork/workspaces/<workspace id>/terminals/<conversation id>/`
holds:

- `output.log`: everything the shell wrote, append-only, including the escape codes. Replaying it rebuilds the screen
  and the command log.
- `history`: the bash history of this terminal (`HISTFILE`, flushed after every command).
- `meta.json`: `{ running, cwd }`.

## The shell

`src/server/terminals.ts` starts `/bin/bash --rcfile src/server/bashrc.sh -i` through `node-pty`, in a clean
environment with `TERM=xterm-256color`, and `CLAUDE_CONFIG_DIR` when its workspace uses another Claude account than the
default one (see "Accounts" in [settings.md](settings.md)). `bashrc.sh` loads `/etc/profile` and `~/.bash_profile` (or `~/.bashrc`),
then adds shell integration with a `DEBUG` trap and `PROMPT_COMMAND`, as bash 3.2 has no `preexec` or `PS0`:

| Code | Meaning |
|---|---|
| OSC 133;A | prompt starts |
| OSC 133;B | prompt printed, the command is typed after this |
| OSC 633;E;*command* | the command line (from `history 1`; `;`, `\` and newlines escaped as VS Code does) |
| OSC 133;C | command entered, output starts |
| OSC 133;D;*exit code* | command finished |
| OSC 7;file://*host*/*path* | working directory, stored as `cwd` and used when resuming |
| OSC 7775;start / end;*reason* | written by `terminals.ts` where a shell starts and ends |

npm doesn't always run node-pty's install scripts, which leaves its prebuilt `spawn-helper` without its execute
bit. `terminals.ts` sets it before starting a shell.

## Status

The backend follows what each running shell is doing from its output (`src/server/shellstate.ts`): the command
line (OSC 633;E), a command starting (133;C) and ending with its exit code (133;D), and programs asking for
attention. That gives the terminal's status in the conversation list:

| Status | When |
|---|---|
| Needs your input | A program rang the bell or sent a notification (OSC 9, OSC 777;notify) while a command runs. Cleared when you type, or the command ends |
| Running: *command* | A command is running |
| Failed (exit *n*) | The last command ended with an exit code other than 0 |
| Ready | The shell is at its prompt |
| Shell ended | No shell is running |
| Archived | You archived it (only possible once its shell has ended), see "Ending and resuming" |

- The bell only counts while a command runs: at the prompt bash rings it itself, eg. when tab completion finds
  nothing. Programs that wait for input without ringing the bell (most password prompts, y/n questions) just look
  busy. The `claude` CLI rings the bell or sends a notification when it waits for you, depending on its
  notification setting.
- What the terminal in the browser sends by itself (focus reports, answers to cursor position, device attribute and
  color queries) doesn't count as typing (`isAutomaticReply`).
- A command ending, or the shell exiting by itself (not stopped or removed), makes the terminal unread if nobody
  is looking at it, as a Claude turn ending does (see "Unread" in [conversations.md](conversations.md)).
- Full-screen and long-running programs (vim, less, `claude`, a dev server) are "Running" until they exit, and
  keep the workspace at Working.
- Inside ssh or another shell without our rcfile there are no shell integration codes: the status stays at what
  the outer shell reported.
- The state is kept in memory only. That's enough: the shells end with the backend.

## Ending and resuming

When a shell exits, or the backend stops, `terminals.ts` appends an end marker: it leaves the alternate screen if a
program like vim or less was running, resets colors and shows the cursor, and draws a dim divider
(`──── exited · 27 Nov 2026, 16:55 ────`). A crash can't write anything, so when the backend starts it looks for
terminals still marked `running` and appends a "disconnected" divider, dated at the log's last write. The shell's
pty closes with the backend, so bash gets a SIGHUP and exits.

Resuming starts a new shell on the same log, in the last working directory, with a "new shell" divider. In the
browser: the Resume button, or Enter.

An archived terminal (see "Archiving conversations and terminals" in [ui.md](ui.md)) can't be resumed: the
browser shows that it is archived instead of the Resume button, and the backend refuses `term.open` for it. Only a
terminal whose shell has ended can be archived.

Stop ends the shell and keeps the log. Removing the terminal from its workspace, or deleting the workspace, ends the shell
and deletes the log.

A terminal whose shell doesn't run can move to another workspace (see "Moving a conversation" in [ui.md](ui.md)):
its folder (`output.log`, `history`, `meta.json`) moves to the new workspace's folder, and resuming starts the new shell
there. While its shell runs it can't move, as the shell writes its log and history in the old workspace's folder.

## In the browser

The terminal talks to the backend over the WebSocket (see `src/shared/protocol.ts`, `src/server/push.ts`):

- `term.attach` with an offset in the log. The backend sends `term.data` from there and keeps sending new output.
  Offset -1 attaches fresh: it replays the last 4 MB of the log (starting at a line, with a note that earlier
  output isn't shown). One terminal is attached per connection.
- After a reconnect the browser attaches again from the offset it had, so it picks up exactly where it was,
  including the divider if the backend was restarted. Meanwhile it shows "Disconnected, reconnecting…".
- Each attach has an `attachId` that comes back with the output, so output of an earlier attach that was still on
  its way is ignored.
- `term.input` carries the keys. The WebSocket keeps them in order.
- `term.resize` is sent when the terminal's size changes, and when a shell turns out to be running after attaching
  (it may have been started with another size).
- The first `term.data` after a fresh attach tells how much of the log existed already (`replayUntil`). Output up
  to there is a replay: it contains the terminal queries of earlier programs (cursor position, colors, ...), which
  xterm.js answers again. Those answers must not reach the shell as typed input, so input is dropped while
  replayed output is being parsed.

**The command log.** `src/client/terminal/session.ts` handles the OSC codes in xterm.js
(`parser.registerOscHandler`). At 133;B it places a marker on the prompt line; at 133;C that marker becomes a
command entry; 133;D adds the exit code and a marker for the end of its output. Clicking an entry scrolls to the
command and selects its output (`selectLines`). Failed commands are red, running ones blue, interrupted ones (a
shell that ended during the command) yellow. The scrollback is 100,000 lines; entries whose lines have left it are
greyed out.

The command log can be resized by dragging its edge, and collapsed to a narrow strip with the button in its
header (`src/client/components/TerminalPane.tsx`, a `react-resizable-panels` group). It keeps being filled while
collapsed. Its width and whether it is collapsed are remembered in the browser's `localStorage`, for all terminals
together. The terminal refits to the space it gets and tells the shell its new size.

Switching the layout, or hot-reloading the terminal's code, creates the terminal in the browser again and replays
its log. The shell is not affected.
