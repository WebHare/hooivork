/* Groups runs of tool calls in a chat into one collapsible line with a summary, eg. "Read 3 files, ran 2 commands".
   Used by the chat pane (client/components/ChatPane.tsx) and the conversation log (server/chatlog.ts), so they
   group the same way. See doc/conversations.md, "Showing it" */

/** What a chat item of role "tool" tells about its tool call */
export interface ToolCallInfo {
  /** The tool's name, eg. "Bash" or "mcp__hooivork__show_image" */
  name: string;
  /** The file it worked on, for the tools that edit files */
  file?: string;
  /** Whether its result was an error */
  failed?: boolean;
}

/** The fields of a chat item that grouping looks at */
export interface GroupableItem {
  key: string;
  role: string;
  tool?: ToolCallInfo;
}

export interface ToolGroup<T extends GroupableItem> {
  type: "toolgroup";
  /** The key of its first call. Stays the same while calls are added to the group */
  key: string;
  items: T[];
  /** Plain text, not HTML, eg. "Read 3 files, ran 2 commands" */
  summary: string;
  /** How many of its calls failed */
  failed: number;
}

/** The fewest consecutive tool calls that are grouped. A single call stays a line of its own */
export const minGroupSize = 2;

/** The items with every run of at least `minGroupSize` consecutive tool calls replaced by a group. Claude's thinking
    (role "thinking") just before a tool call belongs to its run: it doesn't split a run, and isn't counted */
export function groupToolCalls<T extends GroupableItem>(items: readonly T[]): Array<T | ToolGroup<T>> {
  const result: Array<T | ToolGroup<T>> = [];
  let run: T[] = [];
  let thinking: T[] = []; //thinking items that join the run if a tool call follows them
  const flush = () => {
    const calls = run.filter(item => item.role === "tool");
    if (calls.length >= minGroupSize)
      result.push({ type: "toolgroup", key: run[0].key, items: run, summary: summarizeToolCalls(calls.map(item => item.tool ?? { name: "tool" })), failed: calls.filter(item => item.tool?.failed).length });
    else
      result.push(...run);
    run = [];
  };
  for (const item of items) {
    if (item.role === "thinking") {
      thinking.push(item);
    } else if (item.role === "tool") {
      run.push(...thinking, item);
      thinking = [];
    } else {
      flush();
      result.push(...thinking, item);
      thinking = [];
    }
  }
  flush();
  result.push(...thinking);
  return result;
}

export function isToolGroup<T extends GroupableItem>(entry: T | ToolGroup<T>): entry is ToolGroup<T> {
  return (entry as ToolGroup<T>).type === "toolgroup";
}

function plural(count: number, one: string, more: string) {
  return count === 1 ? one : more.replace("#", String(count));
}

function baseName(file: string) {
  return file.split(/[\\/]/).filter(Boolean).pop() ?? file;
}

/** How a kind of tool call is described, by the number of calls (and the files, for editing tools) */
const kinds: Array<{ tools: string[]; describe: (count: number, files: string[]) => string }> = [
  { tools: ["Read", "NotebookRead"], describe: count => plural(count, "read 1 file", "read # files") },
  { tools: ["Grep", "Glob", "LS", "ToolSearch"], describe: count => plural(count, "searched once", "searched # times") },
  { tools: ["Bash", "BashOutput", "KillShell", "Monitor"], describe: count => plural(count, "ran 1 command", "ran # commands") },
  {
    tools: ["Edit", "MultiEdit", "Write", "NotebookEdit"], describe: (count, files) => {
      if (!files.length)
        return plural(count, "edited 1 file", "edited # files");
      const shown = files.slice(0, 3).join(", ");
      return `edited ${shown}${files.length > 3 ? ` and ${files.length - 3} more` : ""}`;
    }
  },
  { tools: ["WebSearch"], describe: count => plural(count, "searched the web", "searched the web # times") },
  { tools: ["WebFetch"], describe: count => plural(count, "fetched 1 page", "fetched # pages") },
  { tools: ["Agent", "Task"], describe: count => plural(count, "started 1 agent", "started # agents") },
  { tools: ["TodoWrite"], describe: () => "updated its plan" },
  //Claude's own task list (see server/claudetasks.ts). Not TaskStop and TaskOutput: those are about background tasks
  { tools: ["TaskCreate", "TaskUpdate", "TaskGet", "TaskList"], describe: () => "updated its tasks" }
];

/** A summary of tool calls, in the order the kinds were first used, eg. "Read 3 files, edited App.tsx, ran 1 command" */
export function summarizeToolCalls(calls: readonly ToolCallInfo[]): string {
  const counts = new Map<number, { count: number; files: string[] }>(); //by index in kinds, -1 for other tools
  for (const call of calls) {
    const kind = kinds.findIndex(k => k.tools.includes(call.name));
    const entry = counts.get(kind) ?? { count: 0, files: [] };
    entry.count++;
    if (call.file && !entry.files.includes(baseName(call.file)))
      entry.files.push(baseName(call.file));
    counts.set(kind, entry);
  }
  const parts = [...counts].map(([kind, { count, files }]) => kind >= 0
    ? kinds[kind].describe(count, files)
    : plural(count, "used 1 other tool", "used # other tools"));
  if (counts.size === 1 && counts.has(-1)) //only other tools: "used 3 tools"
    parts[0] = parts[0].replace(" other", "");
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
