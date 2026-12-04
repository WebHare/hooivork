/* Hooivork's own slash commands in the backend: reads src/hooivork.yaml, and finds and loads the entrypoint of the
   command a message is. See doc/commands.md.

   The commands themselves live with their feature (eg. blockers.ts): the yaml names their exported function. */

import { readFileSync } from "node:fs";
import YAML from "yaml";
import { matchCommand, parseEntrypoint, parseHooivorkConfig, type CommandDefinition, type HooivorkConfig } from "../shared/commands.ts";
import type { CheckedFile } from "./promptfiles.ts";
import type { PromptImage } from "../shared/images.ts";
import type { ConversationRunner, StartTurnOptions } from "./conversations.ts";
import type { Conversation } from "./state.ts";

/** What a command in the backend gets, when a message that is the command was sent to a conversation */
export interface ServerCommandContext {
  /** What followed the command, trimmed. "" if nothing */
  args: string;
  /** The images and other files sent along with it, as checked */
  images: PromptImage[];
  files: CheckedFile[];
  conversations: ConversationRunner;
}

/** What a command does with the message */
export interface ServerCommandRun {
  /** Called with the conversation while the state is locked, before anything is stored: throw to refuse */
  check?(conversation: Conversation): void;
  /** Run it, instead of the turn the message would have started. `turn` is that turn: its prompt is the message as
      sent, its files are stored already */
  run(turn: StartTurnOptions): void | Promise<void>;
}

/** The entrypoint of a command that runs in the backend (`server/…` or `plugins/…`). Throw to refuse the message
    (eg. missing arguments): it then stays in the message box, with the error */
export type ServerCommand = (context: ServerCommandContext) => ServerCommandRun;

/** src/ (or dist/ in the npm package): hooivork.yaml is there, and entrypoints are relative to it */
const baseUrl = new URL("../", import.meta.url);
/** The npm package runs compiled JavaScript */
const compiled = import.meta.url.endsWith(".js");

let config: HooivorkConfig | undefined;

/** hooivork.yaml, read once. Throws if it is wrong */
export function getHooivorkConfig(): HooivorkConfig {
  config ??= parseHooivorkConfig(YAML.parse(readFileSync(new URL("hooivork.yaml", baseUrl), "utf8")));
  return config;
}

/** The exported function an entrypoint names. Throws if the file doesn't export it */
export async function loadEntrypoint(entrypoint: string): Promise<unknown> {
  const { file, exportName } = parseEntrypoint(entrypoint);
  const module = await import(new URL(compiled ? file.replace(/\.tsx?$/, ".js") : file, baseUrl).href) as Record<string, unknown>;
  if (typeof module[exportName] !== "function")
    throw new Error(`${file} doesn't export a function ${exportName}`);
  return module[exportName];
}

/** Which of Hooivork's commands a message is, if any. `command` is its function when it runs in the backend, null
    when it runs in the browser (which then didn't take it: the message goes to Claude) */
export async function findCommand(text: string): Promise<{ definition: CommandDefinition; args: string; command: ServerCommand | null } | null> {
  const match = matchCommand(getHooivorkConfig().slashCommands.commands, text);
  if (!match)
    return null;
  const server = parseEntrypoint(match.command.entrypoint).side === "server";
  return { definition: match.command, args: match.args, command: server ? await loadEntrypoint(match.command.entrypoint) as ServerCommand : null };
}
