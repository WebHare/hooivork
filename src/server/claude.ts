/* Helpers around Claude Code that don't need the Agent SDK */

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Hooivork's own Claude Code plugin (src/claude-plugin, dist/claude-plugin in the npm package), loaded into every
    conversation with the SDK's `plugins` option. Its skill `hooivork:about` tells Claude what Hooivork is and offers */
export const hooivorkClaudePlugin = { type: "local" as const, path: fileURLToPath(new URL("../claude-plugin", import.meta.url)) };
/** The allow rules for its skills, so loading one never asks for permission */
export const hooivorkSkillRules = ["Skill(hooivork:about)"];

const home = os.homedir();

/** Locations to look for the tools Claude runs, in case Hooivork itself was started with a minimal PATH */
const extraPaths = ["/opt/homebrew/bin", "/usr/local/bin", `${home}/.local/bin`, `${home}/.claude/local`];

/** Variables Claude gets from the environment that started Hooivork */
const claudeEnvKeys = new Set([
  "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "SSH_AUTH_SOCK",
  //authentication and providers. CLAUDE_CONFIG_DIR is set per account, see getClaudeEnv
  "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_SKIP_BEDROCK_AUTH", "CLAUDE_CODE_SKIP_VERTEX_AUTH", "CLAUDE_CODE_OAUTH_TOKEN", "CLOUD_ML_REGION",
  "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT",
  //network
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE", "SSL_CERT_DIR"
]);
const claudeEnvPrefixes = ["ANTHROPIC_", "AWS_", "VERTEX_REGION_"];

/** The Claude Code configuration folder Hooivork was started with (CLAUDE_CONFIG_DIR), undefined for Claude Code's
    own default (~/.claude): the folder of the default account. Taken at startup: process.env.CLAUDE_CONFIG_DIR
    changes while the SDK reads the transcripts of another account (see inConfigDir in accounts.ts) */
export const startupConfigDir: string | undefined = process.env.CLAUDE_CONFIG_DIR || undefined;

/** The configuration folder of the default account as a path */
export function getDefaultConfigDir() {
  return startupConfigDir ?? path.join(home, ".claude");
}

/** A clean environment for Claude: whatever happened to be set in the shell that started Hooivork (NODE_*, the
    variables of some project's tooling, ...) shouldn't leak into its sessions. But what Claude needs to log in and
    reach the API (API keys, Bedrock/Vertex settings, proxies, CA certificates) must.
    `configDir`: the configuration folder of the account (see accounts.ts); undefined for the default account */
export function getClaudeEnv(configDir?: string): Record<string, string> {
  const env: Record<string, string> = {};
  const dir = configDir ?? startupConfigDir;
  if (dir)
    env.CLAUDE_CONFIG_DIR = dir;
  for (const [key, value] of Object.entries(process.env))
    if (value && (claudeEnvKeys.has(key) || claudeEnvPrefixes.some(prefix => key.startsWith(prefix))))
      env[key] = value;
  const paths = [...extraPaths, ...(process.env.PATH ?? "").split(":"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  env.PATH = [...new Set(paths.filter(Boolean))].join(":");
  env.TERM = "xterm-256color";
  return env;
}

/** Quote a string for bash */
export function shellQuote(str: string) {
  return `'${str.replaceAll("'", `'\\''`)}'`;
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

/** The Claude Code executable the Agent SDK starts: the native binary in its package for this platform. Looked up
    like the SDK does it (on Linux both the glibc and the musl build), null if none is installed */
export function findClaudeExecutable(): string | null {
  const require = createRequire(import.meta.url);
  const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  const candidates = process.platform === "linux" ? [pkg, `${pkg}-musl`] : [pkg];
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  for (const candidate of candidates)
    try {
      const found = require.resolve(`${candidate}/${exe}`);
      if (existsSync(found))
        return found;
    } catch {
      //not installed, try the next one
    }
  return null;
}

export interface ClaudeCheck {
  /** Why Claude conversations probably won't start, "" if they look fine */
  problem: string;
}

/** What Claude Code reports with `claude auth status`: whether it is logged in, and as whom */
export interface AuthStatus {
  loggedIn: boolean;
  /** "claude.ai", "console", "none", ... */
  authMethod: string;
  email: string;
  orgName: string;
  /** The claude.ai subscription, eg. "pro", "max" or "team". "" if unknown or not logged in with a subscription */
  subscription: string;
}

/** Ask Claude Code whether it is logged in with the configuration folder `configDir` (undefined: the default
    account's). Throws if it can't be started or doesn't answer */
export async function getAuthStatus(configDir?: string): Promise<AuthStatus> {
  const exe = findClaudeExecutable();
  if (!exe)
    throw new Error(`Claude Code isn't installed for this system (${process.platform}-${process.arch})`);
  let output: string;
  try {
    output = (await execFileAsync(exe, ["auth", "status", "--json"], { env: getClaudeEnv(configDir), timeout: 30_000 })).stdout;
  } catch (e) {
    //Not logged in also exits with an error, but still prints the status
    output = (e as { stdout?: string }).stdout ?? "";
    if (!output.trim())
      throw new Error(`Claude Code (${exe}) can't be started: ${(e as Error).message}`);
  }
  let status: Record<string, unknown>;
  try {
    status = JSON.parse(output) as Record<string, unknown>;
  } catch {
    throw new Error(`Claude Code (${exe}) didn't report whether it is logged in`);
  }
  const str = (value: unknown) => typeof value === "string" ? value : "";
  return { loggedIn: status.loggedIn === true, authMethod: str(status.authMethod), email: str(status.email), orgName: str(status.orgName), subscription: str(status.subscriptionType) };
}

/** Check whether Claude conversations can start: the Agent SDK's Claude Code is there, runs, and is logged in */
export async function checkClaude(): Promise<ClaudeCheck> {
  const env = getClaudeEnv();
  const exe = findClaudeExecutable();
  if (!exe)
    return { problem: `Claude Code isn't installed for this system (${process.platform}-${process.arch}): the Agent SDK has no package with its executable. Install Hooivork's dependencies again (npm install).` };

  let output: string;
  try {
    output = (await execFileAsync(exe, ["auth", "status", "--json"], { env, timeout: 30_000 })).stdout;
  } catch (e) {
    //Not logged in also exits with an error, but still prints the status
    output = (e as { stdout?: string }).stdout ?? "";
    if (!output.trim())
      return { problem: `Claude Code (${exe}) can't be started: ${(e as Error).message}` };
  }
  let status: { loggedIn?: boolean };
  try {
    status = JSON.parse(output) as { loggedIn?: boolean };
  } catch {
    return { problem: `Claude Code (${exe}) didn't report whether it is logged in` };
  }
  if (!status.loggedIn)
    return { problem: "Claude Code isn't logged in. Run 'claude' in a terminal and log in with /login, or set ANTHROPIC_API_KEY in the environment that starts Hooivork." };
  return { problem: "" };
}

/** Claude Code's prompt suggestions (the SDK's promptSuggestions option) stay off in Hooivork's sessions without
    this, for reasons inside Claude Code (its back-offs, see "Suggested next prompt" in doc/conversations.md).
    CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=true turns them on, unless the user turned them off: with that variable
    themselves (then theirs is passed on) or with promptSuggestionEnabled: false in the account's settings.json
    (the variable would win over it). `configDir`: as for getClaudeEnv */
export function getPromptSuggestionEnv(configDir?: string): Record<string, string> {
  const own = process.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION;
  if (own)
    return { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: own };
  const dir = configDir ?? startupConfigDir ?? path.join(home, ".claude");
  try {
    const settings = JSON.parse(readFileSync(path.join(dir, "settings.json"), "utf8")) as { promptSuggestionEnabled?: unknown };
    if (settings.promptSuggestionEnabled === false)
      return {};
  } catch {
    //no settings, or not readable: nothing turned them off
  }
  return { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "true" };
}
