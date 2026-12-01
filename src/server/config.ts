/* Where Hooivork keeps its data, and its configuration file.

   ~/.hooivork/                       (or $HOOIVORK_HOME)
     config.yml                       settings, see Config
     settings.yml                     the settings changed in the UI, see settings.ts
     tasks.yml                        the tasks and their conversations, see state.ts
     token                            the access token, see auth.ts
     tasks/<task id>/                 the big things of one task
       conversations/<conversation id>.html   the readable log of one Claude conversation, see chatlog.ts
       terminals/<conversation id>/   the log of one terminal, see terminals.ts
       drafts.json                    the unsent texts in the message box, see drafts.ts */

import { existsSync } from "node:fs";
import { mkdir, readFile, rename } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as YAML from "yaml";

export interface Config {
  /** Port the application listens on */
  port: number;
  /** Address to listen on. Anything but a loopback address exposes shells as your user to the network */
  host: string;
  /** The plugins to load, by name, with their settings. See doc/plugins.md */
  plugins: Record<string, Record<string, unknown>>;
}

export const defaultPort = 7775;

export const homeDir = path.resolve(process.env.HOOIVORK_HOME || path.join(os.homedir(), ".hooivork"));

export const paths = {
  config: path.join(homeDir, "config.yml"),
  settings: path.join(homeDir, "settings.yml"),
  tasksFile: path.join(homeDir, "tasks.yml"),
  token: path.join(homeDir, "token"),
  tasksDir: path.join(homeDir, "tasks")
};

const taskIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const conversationIdPattern = /^[a-z0-9]{1,64}$/;

/* Ids become folder names and also arrive from the browser, so they are checked wherever they turn into a path */

export function isValidTaskId(id: unknown): id is string {
  return typeof id === "string" && taskIdPattern.test(id);
}

export function isValidConversationId(id: unknown): id is string {
  return typeof id === "string" && conversationIdPattern.test(id);
}

/** The folder for the big things of a task */
export function getTaskDir(taskId: string) {
  if (!isValidTaskId(taskId))
    throw new Error(`Invalid task id '${taskId}'`);
  return path.join(paths.tasksDir, taskId);
}

/** The folder for the log of a terminal */
export function getTerminalDir(taskId: string, convId: string) {
  if (!isValidConversationId(convId))
    throw new Error(`Invalid conversation id '${convId}'`);
  return path.join(getTaskDir(taskId), "terminals", convId);
}

/** The readable log of a Claude conversation, see chatlog.ts */
export function getConversationLogPath(taskId: string, convId: string) {
  if (!isValidConversationId(convId))
    throw new Error(`Invalid conversation id '${convId}'`);
  return path.join(getTaskDir(taskId), "conversations", `${convId}.html`);
}

/** The drafts of a task's messages, see drafts.ts */
export function getDraftsPath(taskId: string) {
  return path.join(getTaskDir(taskId), "drafts.json");
}

/** Where the data was kept before Hooivork was renamed from UniCoder */
export const legacyHomeDir = path.join(os.homedir(), ".unicoder");

/** Move the data of UniCoder (Hooivork's old name) to its new place, if that doesn't exist yet. Returns whether it
    moved anything */
export async function migrateLegacyHomeDir(from: string, to: string) {
  if (existsSync(to) || !existsSync(from))
    return false;
  await rename(from, to);
  return true;
}

export async function ensureHomeDir() {
  //Only for the default place: with HOOIVORK_HOME you chose the folder yourself
  if (!process.env.HOOIVORK_HOME && await migrateLegacyHomeDir(legacyHomeDir, homeDir))
    console.log(`Moved ${legacyHomeDir} to ${homeDir} (Hooivork was called UniCoder before)`);
  await mkdir(paths.tasksDir, { recursive: true, mode: 0o700 });
}

export async function loadConfig(): Promise<Config> {
  let parsed: Partial<Config> = {};
  try {
    parsed = (YAML.parse(await readFile(paths.config, "utf8")) ?? {}) as Partial<Config>;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error(`Cannot read ${paths.config}: ${(e as Error).message}`);
  }
  return {
    port: Number(parsed.port) || defaultPort,
    host: parsed.host || "127.0.0.1",
    plugins: parsed.plugins ?? {}
  };
}

/** Replace a leading ~ by the home directory */
export function expandHome(folder: string) {
  return folder.replace(/^~(?=\/|$)/, os.homedir());
}
