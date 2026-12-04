/* The module vite.commands.ts makes from src/hooivork.yaml */

declare module "virtual:hooivork-commands" {
  import type { ClientCommand, CommandDefinition } from "../shared/commands.ts";
  /** All of Hooivork's own commands */
  export const commands: CommandDefinition[];
  /** The commands that run in the browser, with their entrypoint */
  export const clientCommands: Array<{ definition: CommandDefinition; run: ClientCommand }>;
}
