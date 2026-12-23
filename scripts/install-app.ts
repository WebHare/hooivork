/* Builds the packaged Electron app from the sources and replaces the installed one with it (see "Installing your own
   build" in doc/electron.md):

     npm run install:app                  quits Hooivork when it's built, replaces it and starts it again
     npm run install:app -- --on-quit     replaces it when you quit Hooivork yourself
     --target <path>                      default /Applications/Hooivork.app
     --no-build                           installs the last build again

   Nothing happens to the installed app until the new one is built, its signature checked and copied next to it. A
   detached process then does the swap, as this script may run in Hooivork itself (eg. by Claude in a conversation),
   which would end it halfway. */

import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, openSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    "on-quit": { type: "boolean", default: false },
    "no-build": { type: "boolean", default: false },
    target: { type: "string", default: "/Applications/Hooivork.app" },
    swap: { type: "boolean", default: false } //internal: the detached process
  }
});

const root = path.resolve(import.meta.dirname, "..");
const target = path.resolve(args.target);
/** On the same volume as the target, so that putting it in place is only a rename */
const staged = path.join(path.dirname(target), `.${path.basename(target)}.new`);
const previous = path.join(path.dirname(target), `.${path.basename(target)}.old`);
const logFile = path.join(homedir(), "Library/Logs/Hooivork/install-app.log");
/** How long Hooivork gets to quit when we ask it to */
const quitTimeout = 60_000;

/** The running processes of the installed app: the app itself and its backend, which runs with the same executable */
function getRunning(): { pid: number; backend: boolean }[] {
  const executable = path.join(target, "Contents/MacOS/Hooivork");
  return execFileSync("ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\n")
    .map(line => /^\s*(\d+) (.*)$/.exec(line))
    .filter(match => match !== null)
    .filter(([, , command]) => command === executable || command.startsWith(executable + " "))
    .map(([, pid, command]) => ({ pid: Number(pid), backend: command.includes("/dist/server/main.js") }));
}

function build(): string {
  const run = (command: string, params: string[], cwd = root) => execFileSync(command, params, { cwd, stdio: "inherit" });
  const arch = process.arch === "x64" ? "x64" : "arm64";
  const app = path.join(root, "electron/release", arch === "x64" ? "mac" : "mac-arm64", "Hooivork.app");
  if (!args["no-build"]) {
    /* Signed with the same certificate as the released app, macOS sees it as the same app: it keeps its permissions
       and can still update itself to a newer release. Not notarized, which only downloaded apps need, and so
       without Apple's timestamps: asking for one per file takes minutes */
    const identities = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" });
    const signed = identities.includes("Developer ID Application: WebHare bv");
    if (!signed)
      console.warn("No Developer ID certificate of WebHare in your keychain: signing ad hoc. macOS will ask for the app's permissions again, and it can't update itself.");
    run("npm", ["run", "build"]);
    run("npm", ["run", "build:electron"]);
    run("scripts/stage-app.sh", [arch]);
    run(path.join(root, "electron/node_modules/.bin/electron-builder"), ["--mac", "dir", `--${arch}`, "--publish", "never",
      "-c.mac.notarize=false", "-c.mac.timestamp=none", `-c.mac.identity=${signed ? "WebHare bv (MF6WPNPK5H)" : "-"}`], path.join(root, "electron"));
  }
  if (!existsSync(app))
    throw new Error(`There is no build in ${app}`);
  run("codesign", ["--verify", "--deep", "--strict", app]);
  return app;
}

function install() {
  if (process.platform !== "darwin")
    throw new Error("The packaged app is only for macOS");
  const app = build();
  rmSync(staged, { recursive: true, force: true });
  execFileSync("ditto", [app, `${staged}.tmp`]);
  renameSync(`${staged}.tmp`, staged); //an --on-quit that still waits never finds half a copy

  mkdirSync(path.dirname(logFile), { recursive: true });
  const log = openSync(logFile, "a");
  /* A bare environment: the new app inherits it, and shouldn't get what Hooivork and Claude Code set for the
     commands they run */
  const env = Object.fromEntries(["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG"]
    .flatMap(name => process.env[name] ? [[name, process.env[name]]] : []));
  spawn(process.execPath, [fileURLToPath(import.meta.url), "--swap", "--target", target, ...args["on-quit"] ? ["--on-quit"] : []],
    { detached: true, stdio: ["ignore", log, log], cwd: "/", env: { ...env, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } }).unref();

  console.log(args["on-quit"] && getRunning().length
    ? "The new Hooivork is ready: it replaces the installed one when you quit it, and then starts."
    : "Replacing the installed Hooivork and starting the new one.");
  console.log(`Log: ${logFile}`);
}

const log = (message: string) => appendFileSync(logFile, `${new Date().toISOString()} ${message}\n`);

/** In the detached process: wait until Hooivork has quit, put the new one in its place and start it */
async function swap() {
  if (!args["on-quit"]) {
    await sleep(1000); //so the output of install() still gets to a conversation
    for (const { pid, backend } of getRunning())
      if (!backend) //it stops the backend itself
        process.kill(pid, "SIGTERM");
  }
  const start = Date.now();
  while (getRunning().length) {
    if (!args["on-quit"] && Date.now() - start > quitTimeout)
      throw new Error(`Hooivork didn't quit in ${quitTimeout / 1000} seconds, it isn't replaced`);
    await sleep(500);
  }
  /** Ours alone, when several of these waited for Hooivork to quit */
  const claimed = `${staged}.${process.pid}`;
  try {
    renameSync(staged, claimed);
  } catch {
    log("Nothing to install: another install:app did it already");
    return;
  }
  try {
    rmSync(previous, { recursive: true, force: true });
    if (existsSync(target))
      renameSync(target, previous);
    try {
      renameSync(claimed, target);
    } catch (e) {
      if (existsSync(previous))
        renameSync(previous, target);
      throw e;
    }
    log(`Installed ${target}`);
  } finally {
    if (existsSync(target))
      execFileSync("open", [target]);
  }
  rmSync(previous, { recursive: true, force: true });
}

if (args.swap)
  await swap().catch((e: unknown) => {
    log(`Failed: ${(e as Error).message}`);
    try {
      execFileSync("osascript", ["-e", `display notification "See ${logFile}" with title "Installing Hooivork failed"`]);
    } catch { /* the log has it */ }
    process.exitCode = 1;
  });
else
  try {
    install();
  } catch (e) {
    console.error(`Not installed: ${(e as Error).message}`);
    process.exitCode = 1;
  }
