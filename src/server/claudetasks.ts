/* Claude's task list: the list Claude Code lets Claude keep of its own work in a conversation, with the tools
   TaskCreate, TaskUpdate, TaskGet and TaskList. Claude only has those tools with the setting claudeTasks (see
   getTaskToolOptions, and "Claude's task list" in doc/settings.md).

   Hooivork shows the list in a bar above the message box ("Tasks 3/7"). It isn't stored: deriveTasks works it out
   from the calls of those tools in the transcript of the conversation's current session, so it survives a reload and
   a restart, and follows a turn as it runs. It is Claude's progress on its own work, read-only for the user. Not to
   be confused with "Left for you" (leftforuser.ts): steps that are the user's to do.
   See "Claude's task list" in doc/conversations.md */

import type { TranscriptMessage } from "./chatmodel.ts";

/** The tools Claude keeps its task list with. TaskStop, TaskOutput and Task (the Agent tool's old name) are about
    background tasks and subagents: other things */
export const taskToolNames = ["TaskCreate", "TaskGet", "TaskList", "TaskUpdate"];
/** What Claude can't use without the setting: also TodoWrite, the older tool for such a list */
const blockedWithoutSetting = [...taskToolNames, "TodoWrite"];
/** Claude Code only gives newer models the task tools with this variable */
const taskToolsVariable = "CLAUDE_CODE_ENABLE_TODO_TOOLS";

/** What the setting claudeTasks means for a Claude Code process: `env` is its environment with the variable that
    gives Claude the task tools, or without it, whatever the environment had (an inherited one must not turn the
    list on); `disallowedTools` takes the tools away, as older models have them without the variable */
export function getTaskToolOptions(enabled: boolean, env: Record<string, string>): { env: Record<string, string>; disallowedTools: string[] } {
  const { [taskToolsVariable]: inherited, ...rest } = env;
  return enabled
    ? { env: { ...rest, [taskToolsVariable]: "1" }, disallowedTools: [] }
    : { env: rest, disallowedTools: [...blockedWithoutSetting] };
}

export interface ClaudeTask {
  /** Claude Code's id for it: "1", "2", … */
  id: string;
  /** What it is, eg. "Run the tests" */
  subject: string;
  /** How to say it while it is worked on, eg. "Running the tests". "" if Claude gave none */
  activeForm: string;
  status: "pending" | "in_progress" | "completed";
}

type Block = { type?: string; text?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; is_error?: boolean; content?: string | Block[] };

const statuses = new Set(["pending", "in_progress", "completed"]);

function blocksOf(msg: TranscriptMessage): Block[] {
  const content = (msg.message as { content?: string | Block[] } | undefined)?.content;
  return typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
}

function textOf(content: Block["content"]): string {
  return typeof content === "string" ? content : (content ?? []).map(block => block.text ?? "").join("\n");
}

const str = (value: unknown) => typeof value === "string" ? value.trim() : "";

/** The task list as it is after `messages`: the transcript of a session (or the messages a turn sent so far), in
    order. Only Claude's own calls count, not those of its subagents (they keep a list of their own), and only calls
    that succeeded.
    - TaskCreate adds a task: its id is in the call's result ("Task #3 created successfully: …").
    - TaskUpdate changes its status, subject or activeForm; the status "deleted" takes it off the list.
    - TaskList's result is the list as Claude Code has it: the derived list follows it.
    - A new task with an id that is on the list already means Claude Code started a new list (eg. in a fork): the
      old one goes.
    - When the user sends a message while every task is completed, the list is over: it goes */
export function deriveTasks(messages: readonly TranscriptMessage[]): ClaudeTask[] {
  let tasks: ClaudeTask[] = [];
  const calls = new Map<string, { name: string; input: Record<string, unknown> }>(); //the calls that wait for their result
  for (const msg of messages) {
    if (msg.parent_tool_use_id) //a subagent's
      continue;
    const blocks = blocksOf(msg);
    if (msg.type === "assistant") {
      for (const block of blocks)
        if (block.type === "tool_use" && block.id && taskToolNames.includes(block.name ?? ""))
          calls.set(block.id, { name: block.name!, input: block.input ?? {} });
      continue;
    }
    if (msg.type !== "user")
      continue;
    const results = blocks.filter(block => block.type === "tool_result");
    if (!results.length) {
      //Something the user sent (or a notice): a list that was finished doesn't stay
      if (tasks.length && tasks.every(task => task.status === "completed") && blocks.some(block => block.type === "text" && block.text?.trim()))
        tasks = [];
      continue;
    }
    //What Claude Code stored about the result: `toolUseResult` in a transcript, `tool_use_result` from the SDK
    const stored = ((msg as { toolUseResult?: unknown }).toolUseResult ?? (msg as { tool_use_result?: unknown }).tool_use_result) as Record<string, unknown> | undefined;
    for (const result of results) {
      const call = calls.get(result.tool_use_id ?? "");
      if (!call)
        continue;
      calls.delete(result.tool_use_id!);
      if (result.is_error || stored?.success === false)
        continue;
      const text = textOf(result.content);
      if (call.name === "TaskCreate") {
        const id = /Task #(\S+) created/.exec(text)?.[1] ?? str((stored?.task as { id?: unknown } | undefined)?.id);
        const subject = str(call.input.subject);
        if (!id || !subject)
          continue;
        if (tasks.some(task => task.id === id))
          tasks = [];
        tasks.push({ id, subject, activeForm: str(call.input.activeForm), status: "pending" });
      } else if (call.name === "TaskUpdate") {
        const id = str(call.input.taskId);
        const task = tasks.find(t => t.id === id);
        if (!task || /not found/i.test(text))
          continue;
        const status = str(call.input.status);
        if (status === "deleted") {
          tasks = tasks.filter(t => t !== task);
          continue;
        }
        if (statuses.has(status))
          task.status = status as ClaudeTask["status"];
        if (str(call.input.subject))
          task.subject = str(call.input.subject);
        if (typeof call.input.activeForm === "string")
          task.activeForm = call.input.activeForm.trim();
      } else if (call.name === "TaskList") {
        const listed = parseTaskList(text, stored);
        if (listed)
          tasks = listed.map(item => ({ ...item, activeForm: tasks.find(task => task.id === item.id)?.activeForm ?? "" }));
      }
    }
  }
  return tasks;
}

/** The tasks in the result of TaskList: its lines are "#1 [completed] Run the tests". Null if it isn't such a result */
function parseTaskList(text: string, stored: Record<string, unknown> | undefined): Array<Omit<ClaudeTask, "activeForm">> | null {
  if (Array.isArray(stored?.tasks)) {
    return (stored.tasks as Array<Record<string, unknown>>)
      .map(task => ({ id: str(task.id), subject: str(task.subject), status: str(task.status) as ClaudeTask["status"] }))
      .filter(task => task.id && task.subject && statuses.has(task.status));
  }
  const lines = text.split("\n").map(line => /^#(\S+) \[(\w+)\] (.+)$/.exec(line.trim()));
  if (!lines.length || lines.some(match => !match || !statuses.has(match[2])))
    return /^no tasks/i.test(text.trim()) ? [] : null;
  return lines.map(match => ({ id: match![1], subject: match![3].trim(), status: match![2] as ClaudeTask["status"] }));
}
