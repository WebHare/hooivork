/* The shell commands a blocker check may run: commands that only read, like git log, gh pr view and curl. A check's
   Bash calls go through checkReadOnlyCommand (a PreToolUse hook in blockers.ts), which allows these and refuses
   every other command, also one the user's settings allow (eg. git commit).

   It's a list of what's allowed, not of what's forbidden: a command, subcommand or option that isn't known to only
   read is refused. The shell's own features that could run or write something else (;, &&, $(...), `...`,
   redirections, variables) are refused too; a pipe into a filter like jq or grep is fine. */

/** Explains what a check may run, for the instructions of Claude and the check, and for a refused command */
export const readOnlyCommandsSummary = "git commands that only read (eg. log, show, status, diff, branch, ls-remote), gh and glab commands that view or list (eg. gh pr view, gh pr checks, glab mr view, glab ci list) and their api command without a method other than GET or fields, and curl without sending data or writing files; their output may be piped into jq, grep, head, tail, wc, cut or sort. No other commands, and no ;, &&, $(...), redirections or variables";

/** Split a command into its piped parts, each a list of words, or return why that isn't possible */
export function splitCommand(command: string): string[][] | string {
  const parts: string[][] = [[]];
  let word: string | null = null;
  let quote: "'" | "\"" | null = null;
  const endWord = () => {
    if (word !== null)
      parts[parts.length - 1].push(word);
    word = null;
  };
  for (let i = 0; i < command.length; ++i) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'")
        quote = null;
      else
        word += ch;
      continue;
    }
    if (ch === "\\") {
      const next = command[i + 1];
      if (next === undefined || next === "\n")
        return "A line continuation isn't allowed";
      word = (word ?? "") + next;
      ++i;
      continue;
    }
    if (ch === "$" || ch === "`")
      return "Variables and command substitution ($, `) aren't allowed";
    if (quote === "\"") {
      if (ch === "\"")
        quote = null;
      else
        word += ch;
      continue;
    }
    if (ch === "'" || ch === "\"") {
      quote = ch;
      word ??= "";
      continue;
    }
    if (ch === " " || ch === "\t") {
      endWord();
      continue;
    }
    if (ch === "|") {
      if (command[i + 1] === "|" || command[i + 1] === "&")
        return "Only a plain pipe (|) is allowed";
      endWord();
      if (!parts[parts.length - 1].length)
        return "An empty command in a pipe";
      parts.push([]);
      continue;
    }
    if (";&<>()\n\r".includes(ch))
      return `The shell operator ${JSON.stringify(ch)} isn't allowed: run one command (optionally piped into a filter)`;
    word = (word ?? "") + ch;
  }
  if (quote)
    return "An unterminated quote";
  endWord();
  if (!parts[parts.length - 1].length)
    return "An empty command";
  return parts;
}

/** Whether `arg` is a short option cluster (eg. -sSL) containing one of `letters` */
function shortHas(arg: string, letters: string) {
  return /^-[^-]/.test(arg) && [...arg.slice(1)].some(ch => letters.includes(ch));
}

/** Whether `arg` is the long option `name`, alone or with =value */
function isLong(arg: string, name: string) {
  return arg === name || arg.startsWith(name + "=");
}

const gitReading = new Set(["log", "show", "status", "diff", "rev-parse", "rev-list", "ls-remote", "ls-files", "ls-tree", "cat-file", "merge-base", "describe", "shortlog", "blame", "grep", "name-rev", "for-each-ref", "show-ref", "cherry", "branch", "tag", "remote", "stash"]);
/** Options of git branch and git tag that make them list (and take patterns instead of names to create) */
const listingOptions = ["-l", "--list", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at"];
/** The other options of git branch and git tag that are fine while listing */
const listingExtraOptions = ["-a", "--all", "-r", "--remotes", "-v", "-vv", "--verbose", "-n", "--sort", "--format", "--color", "--no-color", "--column", "--no-column", "--ignore-case", "-i", "--omit-empty", "--show-current"];

function checkGit(args: string[]): string | null {
  let i = 0;
  //Global options before the subcommand
  for (; i < args.length && args[i].startsWith("-"); ++i) {
    if (args[i] === "-C")
      ++i;
    else if (args[i] !== "--no-pager" && !args[i].startsWith("--no-optional-locks"))
      return `The git option ${args[i]} isn't allowed`;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (!sub || !gitReading.has(sub))
    return `git ${sub ?? ""} isn't a git command that only reads`;
  if (rest.some(arg => isLong(arg, "--output") || isLong(arg, "--open-files-in-pager") || arg === "--ext-diff" || (sub === "grep" && shortHas(arg, "O"))))
    return "Options that write files or run programs aren't allowed";
  if (sub === "branch" || sub === "tag") {
    if (sub === "branch" && rest.length === 1 && rest[0] === "--show-current")
      return null;
    const listing = rest.some(arg => listingOptions.some(opt => isLong(arg, opt)) || (sub === "tag" && /^-n\d*$/.test(arg)));
    for (const arg of rest)
      if (arg.startsWith("-") && !listingOptions.some(opt => isLong(arg, opt)) && !listingExtraOptions.some(opt => isLong(arg, opt)) && !/^-n\d*$/.test(arg))
        return `git ${sub} ${arg} isn't allowed: only listing`;
    if (!listing && rest.some(arg => !arg.startsWith("-")))
      return `git ${sub} with a name creates one: use --list (or eg. --contains) to list`;
    return null;
  }
  if (sub === "remote") {
    const words = rest.filter(arg => arg !== "-v" && arg !== "--verbose");
    if (words.length && !["show", "get-url"].includes(words[0]))
      return `git remote ${words[0]} isn't allowed: only listing, show and get-url`;
    return null;
  }
  if (sub === "stash" && !(rest[0] === "list" || rest[0] === "show"))
    return "Only git stash list and git stash show are allowed";
  return null;
}

/** gh and glab: the subcommands that only view or list, per command group */
const ghReading: Record<string, string[]> = {
  pr: ["view", "list", "checks", "diff", "status"],
  issue: ["view", "list", "status"],
  run: ["view", "list"],
  workflow: ["view", "list"],
  release: ["view", "list"],
  repo: ["view"],
  search: ["*"]
};
const glabReading: Record<string, string[]> = {
  mr: ["view", "list", "diff"],
  issue: ["view", "list"],
  ci: ["list", "get", "status"],
  pipeline: ["list", "get", "status"],
  release: ["view", "list"],
  repo: ["view"]
};

/** The api command of gh and glab: only GET, without fields (which would make it a POST) or a request body */
function checkApi(tool: string, args: string[]): string | null {
  if (args.includes("graphql"))
    return `${tool} api graphql isn't allowed`;
  for (let i = 0; i < args.length; ++i) {
    const arg = args[i];
    let method: string | undefined;
    if (arg === "-X" || arg === "--method")
      method = args[++i];
    else if (arg.startsWith("--method="))
      method = arg.slice("--method=".length);
    else if (/^-X./.test(arg))
      method = arg.slice(2);
    if (method !== undefined && method.toUpperCase() !== "GET")
      return `${tool} api may only GET`;
    if (["-f", "-F", "--field", "--raw-field", "--input"].some(opt => isLong(arg, opt)) || /^-[fF]./.test(arg))
      return `${tool} api with fields or input sends data: only GET without fields`;
  }
  return null;
}

function checkGhLike(tool: string, reading: Record<string, string[]>, args: string[]): string | null {
  const [group, sub] = args;
  if (group === "api")
    return checkApi(tool, args.slice(1));
  const subs = reading[group];
  if (!subs || !(subs.includes("*") || subs.includes(sub)))
    return `${tool} ${group ?? ""} ${sub ?? ""} isn't allowed: only commands that view or list`;
  if (args.some(arg => arg === "--web" || arg === "-w" || arg === "--watch" || arg === "--live"))
    return `${tool} --web, --watch and --live aren't allowed`;
  return null;
}

/** curl: short options that send data, write files or read a config, and short options that take a value */
const curlForbiddenShort = "dFTKoODcQ";
const curlShortWithValue = "HuAewmbxrEyYzCUX";
const curlForbiddenLong = ["--data", "--json", "--form", "--upload-file", "--output", "--remote-name", "--config", "--dump-header", "--trace", "--cookie-jar", "--libcurl", "--stderr", "--quote", "--create-dirs", "--etag-save", "--hsts", "--alt-svc", "--remote-header-name"];

function checkCurl(args: string[]): string | null {
  for (let i = 0; i < args.length; ++i) {
    const arg = args[i];
    let method: string | undefined;
    if (arg.startsWith("--")) {
      if (curlForbiddenLong.some(opt => arg.startsWith(opt)))
        return `curl ${arg.split("=")[0]} isn't allowed: only reading, without writing files`;
      if (arg === "--request")
        method = args[++i] ?? "";
      else if (arg.startsWith("--request="))
        method = arg.slice("--request=".length);
    } else if (arg.startsWith("-") && arg.length > 1) {
      for (let j = 1; j < arg.length; ++j) {
        const ch = arg[j];
        if (curlForbiddenShort.includes(ch))
          return `curl -${ch} isn't allowed: only reading, without writing files`;
        if (curlShortWithValue.includes(ch)) {
          const value = j + 1 < arg.length ? arg.slice(j + 1) : args[++i] ?? "";
          if (ch === "X")
            method = value;
          break;
        }
      }
    }
    if (method !== undefined && !["GET", "HEAD"].includes(method.toUpperCase()))
      return "curl may only GET";
  }
  return null;
}

/** Filters a command's output may be piped into, with their options that write files or don't end */
const filters: Record<string, (args: string[]) => string | null> = {
  jq: () => null,
  grep: () => null,
  wc: () => null,
  cut: () => null,
  head: () => null,
  tail: args => args.some(arg => isLong(arg, "--follow") || shortHas(arg, "fF")) ? "tail -f isn't allowed" : null,
  sort: args => args.some(arg => isLong(arg, "--output") || shortHas(arg, "o")) ? "sort -o isn't allowed" : null
};

function checkPart(words: string[], first: boolean): string | null {
  const [program, ...args] = words;
  if (!first || !["git", "gh", "glab", "curl"].includes(program)) {
    const filter = Object.hasOwn(filters, program) ? filters[program] : undefined;
    if (!filter)
      return `${program} isn't allowed${first ? "" : " in a pipe"}`;
    return filter(args);
  }
  if (program === "git")
    return checkGit(args);
  if (program === "gh")
    return checkGhLike("gh", ghReading, args);
  if (program === "glab")
    return checkGhLike("glab", glabReading, args);
  return checkCurl(args);
}

/** Why a blocker check may not run `command`, or null if it only reads */
export function checkReadOnlyCommand(command: string): string | null {
  const parts = splitCommand(command.trim());
  if (typeof parts === "string")
    return parts;
  for (const [i, words] of parts.entries()) {
    const refusal = checkPart(words, i === 0);
    if (refusal)
      return refusal;
  }
  return null;
}
