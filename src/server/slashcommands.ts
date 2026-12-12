/* The commands and skills Claude Code offers in a folder, for the menu of the message box (see "Slash commands" in
   doc/conversations.md). Asked from a Claude Code started just for this, without a prompt: that costs no tokens and
   takes well under a second. Remembered per folder for a minute, so skills added on disk show up soon.

   Hooivork's own commands aren't here: the UI has them from src/hooivork.yaml. The commands that yaml hides are left
   out, and so are Claude Code's commands with the name of one of Hooivork's. */

import { query as sdkQuery, type SDKUserMessage, type SlashCommand } from "@anthropic-ai/claude-agent-sdk";
import type { SlashCommandInfo } from "../shared/commands.ts";
import { getClaudeEnv, hooivorkClaudePlugin } from "./claude.ts";
import { getHooivorkConfig } from "./commands.ts";
import type { QueryFunction } from "./conversations.ts";

/** How long the commands of a folder are remembered */
const cacheMs = 60_000;
/** How long Claude Code may take to answer */
const timeoutMs = 20_000;

/** What a Query needs for this. The SDK's Query has it; a fake one in the tests may too */
type CommandsQuery = ReturnType<QueryFunction> & { supportedCommands?: () => Promise<SlashCommand[]> };

/** Claude Code's commands as rows of the menu: without the hidden ones and those Hooivork has itself, and once per
    name (Claude Code's own wins, as it does when you run it) */
export function toClaudeCommands(commands: readonly SlashCommand[]): SlashCommandInfo[] {
  const { commands: own, hidden } = getHooivorkConfig().slashCommands;
  const skip = new Set([...hidden, ...own.map(command => command.name)]);
  const rows = new Map<string, SlashCommandInfo>();
  for (const command of [...commands].sort((a, b) => Number(Boolean(b.builtin)) - Number(Boolean(a.builtin)))) {
    if (skip.has(command.name) || rows.has(command.name))
      continue;
    rows.set(command.name, {
      name: command.name,
      description: command.description.replace(/\s+/g, " ").trim(),
      argumentHint: command.argumentHint?.trim() ?? "",
      aliases: (command.aliases ?? []).filter(alias => !skip.has(alias)),
      source: command.builtin ? "claude" : "skill"
    });
  }
  return [...rows.values()];
}

export class SlashCommandSource {
  private query: QueryFunction;
  private cache = new Map<string, { at: number; commands: Promise<SlashCommandInfo[]> }>();

  constructor(query: QueryFunction = sdkQuery) {
    this.query = query;
  }

  /** The commands Claude Code offers in `cwd`, with `additionalDirectories` (their skills count too), for the account
      with configuration folder `configDir` (undefined: the default account): its own commands and skills count too */
  get(cwd: string, additionalDirectories: string[], configDir?: string): Promise<SlashCommandInfo[]> {
    const key = JSON.stringify([configDir ?? "", cwd, ...additionalDirectories]);
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < cacheMs)
      return cached.commands;
    const commands = this.ask(cwd, additionalDirectories, configDir).then(toClaudeCommands);
    this.cache.set(key, { at: Date.now(), commands });
    commands.catch(() => this.cache.delete(key)); //try again next time
    return commands;
  }

  private async ask(cwd: string, additionalDirectories: string[], configDir?: string): Promise<SlashCommand[]> {
    const abort = new AbortController;
    //Claude Code waits for a first message that never comes, and is stopped once it has answered
    const prompt: AsyncIterable<SDKUserMessage> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise(resolve => abort.signal.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true }))
      })
    };
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const claude = this.query({
        prompt,
        options: {
          abortController: abort,
          cwd,
          additionalDirectories,
          //Also the CLAUDE.md files and skills of the additional directories, as for a conversation
          env: { ...getClaudeEnv(configDir), CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" },
          //Hooivork's own skills, as a conversation has them
          plugins: [hooivorkClaudePlugin],
          persistSession: false
        }
      }) as CommandsQuery;
      if (!claude.supportedCommands)
        throw new Error("This version of the Agent SDK can't list the commands");
      const aborted = new Promise<never>((_resolve, reject) => abort.signal.addEventListener("abort", () => reject(new Error("Claude Code didn't list its commands in time")), { once: true }));
      return await Promise.race([claude.supportedCommands(), aborted]);
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }
}
