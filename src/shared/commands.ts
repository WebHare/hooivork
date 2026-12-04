/* Slash commands: what src/hooivork.yaml says about them, and how a message is matched to one. See doc/commands.md.

   The yaml is read by the backend (src/server/commands.ts) and by Vite for the UI (vite.commands.ts): here is what
   both need, without reading files. */

/** One of Hooivork's own commands, as in hooivork.yaml */
export interface CommandDefinition {
  /** Without the leading slash */
  name: string;
  description: string;
  /** What to type after the command, eg. "<what it waits for>". Without one the command takes no arguments: only
      the command on its own is the command, a longer message goes to Claude */
  argumentHint?: string;
  /** It can't be the first message of a conversation */
  startedConversationOnly?: boolean;
  /** `<file below src/>#<exported function>`, see parseEntrypoint */
  entrypoint: string;
}

/** hooivork.yaml */
export interface HooivorkConfig {
  slashCommands: {
    commands: CommandDefinition[];
    /** Names of commands Claude Code reports that the menu doesn't offer */
    hidden: string[];
  };
}

/** Where a command runs: in the browser or in the backend */
export type CommandSide = "client" | "server";

export interface Entrypoint {
  side: CommandSide;
  /** The file, relative to src/ */
  file: string;
  exportName: string;
}

/** What a command in the browser gets */
export interface ClientCommandContext {
  /** What followed the command, trimmed. "" if nothing */
  args: string;
  /** Empty the message box the command was typed in, and wait until that is saved */
  clearDraft: () => Promise<void>;
}

/** The entrypoint of a command that runs in the browser (`client/…`). Throw to refuse: the message box shows the
    error and keeps the message */
export type ClientCommand = (context: ClientCommandContext) => Promise<void>;

const namePattern = /^[a-z0-9][a-z0-9_:-]*$/i;
const entrypointPattern = /^((?:client|server|plugins)\/(?:[\w-]+\/)*[\w.-]+\.tsx?)#([A-Za-z_$][\w$]*)$/;

/** Take an entrypoint apart. Throws if it isn't `<file below src/client, src/server or src/plugins>#<export>` */
export function parseEntrypoint(entrypoint: string): Entrypoint {
  const match = entrypointPattern.exec(entrypoint);
  if (!match || match[1].includes(".."))
    throw new Error(`"${entrypoint}" is not an entrypoint: expected <file in client/, server/ or plugins/>#<exported function>, eg. server/blockers.ts#blockedCommand`);
  return { side: match[1].startsWith("client/") ? "client" : "server", file: match[1], exportName: match[2] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Check the parsed hooivork.yaml. Throws with what is wrong */
export function parseHooivorkConfig(data: unknown): HooivorkConfig {
  const slash = isRecord(data) ? data.slashCommands : undefined;
  if (!isRecord(slash) || !Array.isArray(slash.commands) || !Array.isArray(slash.hidden))
    throw new Error("hooivork.yaml: slashCommands needs a list of commands and a list of hidden commands");
  const commands: CommandDefinition[] = [];
  for (const entry of slash.commands as unknown[]) {
    const name = isRecord(entry) ? entry.name : undefined;
    if (!isRecord(entry) || typeof name !== "string" || !namePattern.test(name))
      throw new Error(`hooivork.yaml: a command needs a name of letters, digits, "-", "_" and ":", got ${JSON.stringify(name)}`);
    const where = `hooivork.yaml: command ${name}`;
    if (commands.some(command => command.name === name))
      throw new Error(`${where} is listed twice`);
    if (typeof entry.description !== "string" || !entry.description.trim())
      throw new Error(`${where} needs a description`);
    if (entry.argumentHint !== undefined && (typeof entry.argumentHint !== "string" || !entry.argumentHint.trim()))
      throw new Error(`${where}: argumentHint must be text`);
    if (entry.startedConversationOnly !== undefined && typeof entry.startedConversationOnly !== "boolean")
      throw new Error(`${where}: startedConversationOnly must be true or false`);
    if (typeof entry.entrypoint !== "string")
      throw new Error(`${where} needs an entrypoint`);
    try {
      parseEntrypoint(entry.entrypoint);
    } catch (e) {
      throw new Error(`${where}: ${(e as Error).message}`);
    }
    commands.push({
      name,
      description: entry.description.trim(),
      ...(entry.argumentHint ? { argumentHint: entry.argumentHint.trim() } : {}),
      ...(entry.startedConversationOnly ? { startedConversationOnly: true } : {}),
      entrypoint: entry.entrypoint
    });
  }
  const hidden = (slash.hidden as unknown[]).map(name => {
    if (typeof name !== "string" || !name.trim())
      throw new Error(`hooivork.yaml: a hidden command must be a name, got ${JSON.stringify(name)}`);
    return name.trim();
  });
  return { slashCommands: { commands, hidden } };
}

/** The command a message is, with its arguments (trimmed). null when the message isn't one of `commands`: it doesn't
    start with "/<name>", or it has arguments while the command takes none (such a message goes to Claude) */
export function matchCommand<T extends { name: string; argumentHint?: string }>(commands: readonly T[], text: string): { command: T; args: string } | null {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  const command = match && commands.find(candidate => candidate.name === match[1]);
  if (!match || !command)
    return null;
  const args = match[2]?.trim() ?? "";
  return args && !command.argumentHint ? null : { command, args };
}
