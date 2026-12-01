/* A command with its arguments as one line of text, for the "command" settings of plugins (see server/plugins.ts):
   arguments are separated by spaces, an argument with spaces goes in double or single quotes. Nothing else is
   special: this is not a shell */

/** Split a line into the command and its arguments */
export function parseCommand(line: string): string[] {
  const args: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of line.matchAll(pattern))
    args.push(match[1] ?? match[2] ?? match[3]);
  return args;
}

/** The line for a command and its arguments: parseCommand gives them back */
export function formatCommand(args: readonly string[]): string {
  return args.map(arg => !arg || /\s/.test(arg) ? (arg.includes('"') ? `'${arg}'` : `"${arg}"`) : arg).join(" ");
}
