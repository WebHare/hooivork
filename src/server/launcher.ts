#!/usr/bin/env node
/* The launcher: what `npm run dev`, `npm start` and the `hooivork` command run. It starts the backend (main.ts, or
   main.js next to it in the npm package) as a child process with the same arguments, and keeps a channel to it so
   the backend can ask to be restarted (see "Restarting the backend" in doc/architecture.md).
   When its first argument is a command instead of an option (eg. `hooivork run <macro>`), it runs that instead (cli.ts,
   loaded only then), without starting a backend.

   The channel is Node's IPC channel on file descriptor 3 (stdio: inherit, inherit, inherit, ipc): the backend finds
   it through NODE_CHANNEL_FD and uses process.send(). The backend's output goes straight to ours.

   The launcher must stay small and import nothing of the backend: it is the one process that keeps running over a
   restart, so a restart only picks up changes to the code it loads itself. */

import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

/** What the backend sends the launcher */
export type LauncherMessage =
  /** Start the backend again once it has exited. It sends this right before it stops */
  | { type: "restart" };

/** The signals the launcher passes on to the backend, after which it exits along with it */
const forwardedSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

function isLauncherMessage(msg: unknown): msg is LauncherMessage {
  return typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === "restart";
}

/** Run `script` with `args` until it exits without having asked for a restart. Resolves with its exit code (128 +
    the signal's number when a signal ended it, like a shell) */
export function launch(script: string, args: string[], { log = console.error }: { log?: (text: string) => void } = {}): Promise<number> {
  return new Promise(resolve => {
    let child: ChildProcess | null = null;
    let restart = false;
    let stopping = false;

    const onSignal = (signal: NodeJS.Signals) => {
      stopping = true;
      child?.kill(signal); //After Ctrl+C in a terminal it got the SIGINT itself too: stopping twice is harmless
    };
    for (const signal of forwardedSignals)
      process.on(signal, onSignal);

    function start() {
      restart = false;
      const current = fork(script, args, { stdio: ["inherit", "inherit", "inherit", "ipc"] });
      child = current;
      current.on("message", (msg: unknown) => {
        if (isLauncherMessage(msg) && msg.type === "restart" && !stopping)
          restart = true;
      });
      current.on("error", e => log(`Hooivork's backend: ${e.message}`));
      /* "close", not "exit": the process may have exited before its last message (the restart it sends right before it
         stops) came in. "close" waits for the IPC channel too, which delivers its messages before it closes */
      current.on("close", (code, signal) => {
        child = null;
        if (restart && !stopping) {
          log("Restarting Hooivork's backend");
          start();
          return;
        }
        for (const sig of forwardedSignals)
          process.off(sig, onSignal);
        resolve(code ?? 128 + (signal ? osSignalNumber(signal) : 0));
      });
    }
    start();
  });
}

function osSignalNumber(signal: NodeJS.Signals): number {
  return ({ SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 } as Record<string, number>)[signal] ?? 0;
}

if (import.meta.main) {
  //.ts from the sources, .js in the npm package (compiled by `npm run build:server`)
  const ext = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
  const args = process.argv.slice(2);
  if (args[0] && !args[0].startsWith("-")) {
    //A command (eg. `hooivork run <macro>`) instead of options: it talks to the backend that runs, see cli.ts
    const { runCommandLine } = await import(new URL(`./cli${ext}`, import.meta.url).href) as typeof import("./cli.ts");
    void runCommandLine(args);
  } else {
    const script = fileURLToPath(new URL(`./main${ext}`, import.meta.url));
    process.exitCode = await launch(script, args);
  }
}
