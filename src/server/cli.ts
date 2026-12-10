/* Hooivork's commands, eg. `hooivork run <macro> [text]`: what the launcher hands over when its first argument is a
   command instead of an option (see "The command line" in doc/architecture.md). The arguments are parsed by
   @webhare/cli.

   A command talks to the backend that runs for the data folder ($HOOIVORK_HOME or ~/.hooivork), like the browser
   does: to the address in its config.yml, with the access token from its token file as the browser's cookie, so it
   goes through the same access control (auth.ts). It imports nothing of the backend but config.ts, so it starts
   quickly and never starts a backend itself */

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { CLIRuntimeError, runCli } from "@webhare/cli";
import { homeDir, loadConfig, paths } from "./config.ts";
import type { API } from "./api.ts";

/** Where the backend listens, and the cookie that logs in */
interface Backend {
  origin: string;
  token: string;
  cookie: string;
}

async function findBackend(): Promise<Backend> {
  const { host, port } = await loadConfig();
  //Listening on every address: the loopback address, which the backend always accepts, reaches it too
  const reachable = ["0.0.0.0", "::"].includes(host) ? "127.0.0.1" : host;
  let token: string;
  try {
    token = (await readFile(paths.token, "utf8")).trim();
  } catch {
    throw new CLIRuntimeError(`Hooivork hasn't run with data folder ${homeDir} yet (it has no access token). Start it first`);
  }
  return { origin: `http://${reachable.includes(":") ? `[${reachable}]` : reachable}:${port}`, token, cookie: `hooivork_token_${port}=${token}` };
}

/** Call the backend's API (see api.ts), as the browser does */
async function callApi<K extends keyof API>(backend: Backend, name: K, data: Parameters<API[K]>[0]): Promise<Awaited<ReturnType<API[K]>>> {
  let response: Response;
  try {
    response = await fetch(`${backend.origin}/api/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: backend.cookie },
      body: JSON.stringify(data ?? {})
    });
  } catch {
    throw new CLIRuntimeError(`Hooivork isn't running: nothing answers at ${backend.origin}/ (data folder ${homeDir}). Start it first`);
  }
  if (response.status === 401 || response.status === 403)
    throw new CLIRuntimeError(`Hooivork at ${backend.origin}/ doesn't accept the access token of data folder ${homeDir}`);
  const body = await response.json().catch(() => null) as { result?: unknown; error?: string } | null;
  if (!body || body.error !== undefined || !response.ok)
    throw new CLIRuntimeError(body?.error || `Hooivork answered with HTTP status ${response.status}`);
  return body.result as Awaited<ReturnType<API[K]>>;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin)
    chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, ""); //the newline that ends the last line
}

/** Open the link in the browser. Through the address that logs in with the token (as printed at startup): the
    backend puts it in a cookie and redirects to the page, keeping the link's #!/ part */
function openInBrowser(backend: Backend, link: string) {
  const url = `${backend.origin}/?token=${encodeURIComponent(backend.token)}${new URL(link).hash}`;
  const [command, ...args] = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url];
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", e => console.error(`Cannot open the browser: ${e.message}`));
  child.unref();
}

/** Run the command line `argv` (the arguments after `hooivork`). Resolves when the command is done (except after
    --help, which @webhare/cli doesn't report: the launcher doesn't wait for it); the exit code is
    in process.exitCode */
export function runCommandLine(argv: string[]): Promise<void> {
  return new Promise(resolve => {
    const run = runCli({
      name: "hooivork",
      description: "Hooivork: workspaces with the Claude Code conversations and terminals working on them. Without a command, `hooivork [--port <port>]` starts it",
      subCommands: {
        run: {
          shortDescription: "Run a macro: start a new conversation with its prompt",
          description: "Start a new conversation in the workspace of the macro, with its prompt. {{text}} in the prompt becomes the text (several words are joined with spaces; - reads it from stdin). The macros are on the Macros page of Hooivork's settings. Prints the link to the conversation",
          flags: {
            "draft": { description: "Only add the prompt as a draft for a new conversation, for you to send" },
            "open": { description: "Open the conversation (or draft) in the browser" }
          },
          options: {
            "title": { description: "The conversation's name (or the draft's title)" }
          },
          arguments: [
            { name: "<macro>", description: "The macro's name" },
            { name: "[text...]", description: "The text for {{text}} in its prompt. - reads it from stdin" }
          ],
          async main({ args, opts }) {
            let text = args.text.join(" ");
            if (text === "-")
              text = await readStdin();
            const backend = await findBackend();
            const result = await callApi(backend, "runMacro", { name: args.macro, text, title: opts.title ?? "", draft: opts.draft });
            console.log(result.link);
            if (opts.open)
              openInBrowser(backend, result.link);
          }
        }
      }
    }, { argv });
    run.onDone = resolve;
  });
}
