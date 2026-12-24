/* Keeps this computer from going to sleep by itself while paired devices can connect (the `keepAwake` setting, see
   "Remote access" in doc/settings.md): a device on the other side of a VPN can't wake it up.

   Done by a system command that runs for as long as the computer must stay awake, and that stops by itself when the
   backend is gone, also when that was killed:
   - macOS: caffeinate -i (no idle sleep; the display may still sleep, and closing the lid still puts it to sleep)
   - Linux: systemd-inhibit --what=idle
   Not on other systems. */

import { spawn, type ChildProcess } from "node:child_process";
import type { Settings } from "../shared/settings.ts";

/** The command that keeps this computer awake until the process `pid` ends, null when there is none for `platform` */
export function getKeepAwakeCommand(platform: NodeJS.Platform, pid: number): string[] | null {
  if (platform === "darwin")
    return ["caffeinate", "-i", "-w", String(pid)];
  if (platform === "linux")
    return ["systemd-inhibit", "--what=idle", "--who=Hooivork", "--why=Paired devices can connect", "tail", `--pid=${pid}`, "-f", "/dev/null"];
  return null;
}

/** Should the computer be kept awake? With the setting on, while at least one device is paired */
export function wantsKeepAwake(settings: Pick<Settings, "keepAwake">, pairedDevices: number) {
  return settings.keepAwake && pairedDevices > 0;
}

export class KeepAwake {
  private command: string[] | null;
  private child: ChildProcess | null = null;
  private error = "";

  /** `command`: instead of this system's (for the tests) */
  constructor(command: string[] | null = getKeepAwakeCommand(process.platform, process.pid)) {
    this.command = command;
  }

  /** Keep the computer awake from now on, or stop doing so */
  set(on: boolean) {
    if (!on) {
      this.child?.kill();
      this.child = null;
      return;
    }
    if (this.child || !this.command)
      return;
    const child = spawn(this.command[0], this.command.slice(1), { stdio: "ignore" });
    this.child = child;
    this.error = "";
    child.on("error", e => {
      if (this.child === child) {
        this.child = null;
        this.error = e.message;
        console.error(`Cannot keep this computer awake (${this.command![0]}): ${e.message}`);
      }
    });
    child.on("exit", () => {
      if (this.child === child)
        this.child = null;
    });
    //Don't keep the backend running for it
    child.unref();
  }

  /** `supported`: this system has a command for it. `active`: the computer is being kept awake now. `error`: why
      that failed */
  getStatus(): { supported: boolean; active: boolean; error: string } {
    return { supported: Boolean(this.command), active: Boolean(this.child), error: this.error };
  }

  close() {
    this.set(false);
  }
}
