/* Helpers around Claude Code that don't need the Agent SDK */

import { execFile } from "node:child_process";
import * as os from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const home = os.homedir();

/** Locations to look for the tools Claude runs, in case Hooivork itself was started with a minimal PATH */
const extraPaths = ["/opt/homebrew/bin", "/usr/local/bin", `${home}/.local/bin`, `${home}/.claude/local`];

/** Variables Claude gets from the environment that started Hooivork */
const claudeEnvKeys = new Set([
  "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "SSH_AUTH_SOCK",
  //authentication and providers
  "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_SKIP_BEDROCK_AUTH", "CLAUDE_CODE_SKIP_VERTEX_AUTH", "CLAUDE_CODE_OAUTH_TOKEN", "CLOUD_ML_REGION",
  "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT",
  //network
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE", "SSL_CERT_DIR"
]);
const claudeEnvPrefixes = ["ANTHROPIC_", "AWS_", "VERTEX_REGION_"];

/** A clean environment for Claude: whatever happened to be set in the shell that started Hooivork (NODE_*, the
    variables of some project's tooling, ...) shouldn't leak into its sessions. But what Claude needs to log in and
    reach the API (API keys, Bedrock/Vertex settings, proxies, CA certificates) must */
export function getClaudeEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (value && (claudeEnvKeys.has(key) || claudeEnvPrefixes.some(prefix => key.startsWith(prefix))))
      env[key] = value;
  const paths = [...extraPaths, ...(process.env.PATH ?? "").split(":"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  env.PATH = [...new Set(paths.filter(Boolean))].join(":");
  env.TERM = "xterm-256color";
  return env;
}

function shellQuote(str: string) {
  return `'${str.replaceAll("'", `'\\''`)}'`;
}

/** The command to continue a conversation interactively in a terminal, with the other folders of its workspace */
export function getResumeCommand(conv: { sessionId: string; cwd: string }, additionalDirectories: string[] = []) {
  if (!conv.sessionId)
    return "";
  const addDirs = additionalDirectories.map(dir => ` --add-dir ${shellQuote(dir)}`).join("");
  const env = additionalDirectories.length ? "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1 " : "";
  return `cd ${shellQuote(conv.cwd)} && ${env}claude --resume ${conv.sessionId}${addDirs}`;
}

/** Open macOS Terminal running the command */
export async function openInTerminal(command: string) {
  if (process.platform !== "darwin")
    throw new Error("Opening a terminal is only supported on macOS");
  const script = `tell application "Terminal"
  activate
  do script ${JSON.stringify(command)}
end tell`;
  await execFileAsync("osascript", ["-e", script], { timeout: 15_000 });
}

/** Open a new macOS Terminal window in a folder */
export async function openFolderInTerminal(folder: string) {
  if (process.platform !== "darwin")
    throw new Error("Opening a terminal is only supported on macOS");
  await execFileAsync("open", ["-a", "Terminal", folder], { timeout: 15_000 });
}
