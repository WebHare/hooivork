/* A scripted stand-in for the Agent SDK's query(), so conversations can be tested without Claude.

   A script is an async generator that gets the turn and yields the SDK messages Claude Code would send. To ask for
   permission or ask questions it calls turn.ask(), which goes through the runner's canUseTool callback exactly like
   Claude Code's would, and waits for the answer:

     const claude = fakeClaude(async function* (turn) {
       yield init();
       const result = await turn.ask("AskUserQuestion", { questions: [...] });
       yield resultMessage();
     });
     const runner = new ConversationRunner({ query: claude.query });

   Like the real query(), the turn throws an AbortError when its AbortController is aborted, even if the script is
   stuck waiting.

   The prompt can be text or a stream of user messages, as with the real query(). With a stream, the script runs for
   each message in turn (each run is a FakeTurn), and the query only ends when the stream ends: like Claude Code,
   which keeps waiting for the next message until its input is closed.

   Like Claude Code, the fake reads the stream while a turn runs. A message that arrives then waits for the next run,
   unless the script takes it into the turn with `yield* turn.takeQueued()` (Claude Code does that when it gets tool
   results). Messages with a uuid get command_lifecycle "started" messages, and the script's result gets the
   `user_message_uuids` of the messages the turn answered, as Claude Code sends them.

   cancelAsyncMessage() drops a message that no turn took in yet, like Claude Code's cancel_async_message, and resolves
   with whether it did.

   The query has setPermissionMode() and setModel(), like the real one: they record what they were asked in
   `controls`. `controls.answerMode` decides the mode the fake says is in effect (the default: the one asked for),
   and throwing from it refuses the change. A script can read `turn.query` to see the current settings.
   mcpServerStatus() answers with `controls.mcpServers`. */

import type { McpServerStatus, Options, PermissionMode, PermissionResult, PermissionUpdate, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { QueryFunction } from "../src/server/conversations.ts";

export interface FakeTurn {
  /** The text of the message the turn answers */
  prompt: string;
  /** The message's content as Claude Code got it: text, or blocks (eg. images and text) */
  content: SDKUserMessage["message"]["content"];
  options: Options;
  /** The permission mode and model the Claude Code of this turn runs with now ("" if left to the default) */
  query: { permissionMode: string; model: string };
  /** Ask permission for a tool call, as Claude Code does, optionally with suggestions for "Always allow". Resolves
      with what the user decided */
  ask(toolName: string, input: Record<string, unknown>, toolUseID?: string, suggestions?: PermissionUpdate[]): Promise<PermissionResult>;
  /** The messages that arrived while this turn ran and that it took in with takeQueued(): their text */
  takenIn: string[];
  /** The same messages as Claude Code got them */
  takenInContent: Array<SDKUserMessage["message"]["content"]>;
  /** Take the messages that arrived while the turn runs into the turn. Yields their command_lifecycle messages */
  takeQueued(): Generator<SDKMessage, void>;
  /** Resolves when a message arrives while the turn runs (right away if one is waiting) */
  messageArrived(): Promise<void>;
}

export type Script = (turn: FakeTurn) => AsyncGenerator<SDKMessage, void>;

let nextId = 0;

export function fakeClaude(script: Script) {
  const turns: FakeTurn[] = [];
  /** The fake Claude's input has ended (the runner closed it), per query */
  const inputsEnded: boolean[] = [];
  const controls = {
    /** What setPermissionMode() and setModel() were asked, in order */
    calls: [] as Array<{ setPermissionMode: string } | { setModel: string | undefined }>,
    /** The mode Claude Code says is in effect after setPermissionMode(mode). Throw to refuse it */
    answerMode: (mode: PermissionMode): PermissionMode => mode,
    /** What mcpServerStatus() answers */
    mcpServers: [] as McpServerStatus[]
  };
  const query: QueryFunction = ({ prompt, options }) => {
    const signal = options.abortController!.signal;
    const current = { permissionMode: options.permissionMode ?? "", model: options.model ?? "" };
    /** Messages read from the stream that no turn took in yet */
    const waiting: SDKUserMessage[] = [];
    let arrived = () => { };
    const run = async function* (first: SDKUserMessage): AsyncGenerator<SDKMessage, void> {
      const answered = first.uuid ? [first.uuid] : [];
      const turn: FakeTurn = {
        prompt: getText(first),
        content: first.message.content,
        options,
        query: current,
        ask: async (toolName, input, toolUseID = `toolu_fake_${++nextId}`, suggestions) => {
          const result = await options.canUseTool!(toolName, input, { signal, toolUseID, requestId: `req_${nextId}`, ...(suggestions ? { suggestions } : {}) });
          if (!result)
            throw new Error("canUseTool returned nothing");
          return result;
        },
        takenIn: [],
        takenInContent: [],
        takeQueued: function* () {
          for (const msg of waiting.splice(0)) {
            turn.takenIn.push(getText(msg));
            turn.takenInContent.push(msg.message.content);
            if (msg.uuid) {
              answered.push(msg.uuid);
              yield lifecycle(msg.uuid, "started");
            }
          }
        },
        messageArrived: () => waiting.length ? Promise.resolve() : new Promise<void>(resolve => arrived = resolve)
      };
      turns.push(turn);
      if (first.uuid)
        yield lifecycle(first.uuid, "started");
      for await (const msg of script(turn))
        yield msg.type === "result" && first.uuid ? { ...msg, user_message_uuids: answered } as SDKMessage : msg;
    };
    const setters = {
      setPermissionMode: async (mode: PermissionMode) => {
        controls.calls.push({ setPermissionMode: mode });
        const effective = controls.answerMode(mode);
        current.permissionMode = effective === "default" ? "" : effective;
        return { mode: effective };
      },
      setModel: async (model?: string) => {
        controls.calls.push({ setModel: model });
        current.model = model ?? "";
      },
      mcpServerStatus: async () => controls.mcpServers,
      cancelAsyncMessage: async (uuid: string) => {
        const index = waiting.findIndex(msg => msg.uuid === uuid);
        if (index >= 0)
          waiting.splice(index, 1);
        return index >= 0;
      }
    };
    if (typeof prompt === "string")
      return Object.assign(abortable(run(userMessage(prompt)), signal), setters);
    const index = inputsEnded.push(false) - 1;
    //Read the stream all the time, also while a turn runs
    let inputDone = false;
    void (async () => {
      for await (const msg of prompt) {
        waiting.push(msg);
        arrived();
      }
      inputDone = true;
      arrived();
    })();
    return Object.assign(abortable((async function* () {
      for (;;) {
        const next = waiting.shift();
        if (next)
          yield* run(next);
        else if (inputDone)
          break;
        else
          await new Promise<void>(resolve => arrived = resolve);
      }
      inputsEnded[index] = true;
    })(), signal), setters);
  };
  return { query, turns, inputsEnded, controls };
}

function userMessage(text: string): SDKUserMessage {
  return { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null } as SDKUserMessage;
}

function lifecycle(uuid: string, state: "started" | "completed"): SDKMessage {
  return { type: "command_lifecycle", command_uuid: uuid, state } as unknown as SDKMessage;
}

function getText(msg: SDKUserMessage) {
  const content = msg.message.content;
  return typeof content === "string" ? content : content.map(block => block.type === "text" ? block.text : "").join("");
}

async function* abortable(messages: AsyncGenerator<SDKMessage, void>, signal: AbortSignal): AsyncGenerator<SDKMessage, void> {
  const aborted = new Promise<never>((_resolve, reject) => {
    const fail = () => reject(Object.assign(new Error("Claude Code process aborted by user"), { name: "AbortError" }));
    if (signal.aborted)
      fail();
    signal.addEventListener("abort", fail, { once: true });
  });
  aborted.catch(() => {}); //only an error if we're still waiting on it
  try {
    for (;;) {
      //Once aborted, nothing runs anymore, as Claude Code's process is gone
      const next = await Promise.race([signal.aborted ? aborted : messages.next(), aborted]);
      if (next.done)
        return;
      yield next.value;
    }
  } finally {
    void messages.return(undefined);
  }
}

/* SDK messages, with only the fields Hooivork reads */

export function init(sessionId: string, cwd: string): SDKMessage {
  return { type: "system", subtype: "init", session_id: sessionId, cwd } as SDKMessage;
}

export function streamText(text: string): SDKMessage {
  return { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } } as SDKMessage;
}

/** A piece of the summary of Claude's thinking, as it streams in */
export function streamThinking(thinking: string): SDKMessage {
  return { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking } } } as SDKMessage;
}

/** The end of a turn. `text` is Claude's final message */
export function resultMessage(isError = false, text = ""): SDKMessage {
  return { type: "result", subtype: "success", is_error: isError, result: text } as SDKMessage;
}

/** Claude Code's session state: running a turn, waiting for the user, or idle (the turn is over) */
export function sessionState(state: "idle" | "running" | "requires_action"): SDKMessage {
  return { type: "system", subtype: "session_state_changed", state } as SDKMessage;
}

/** The background tasks that run now (eg. a Bash command with run_in_background) */
export function backgroundTasks(...ids: string[]): SDKMessage {
  return { type: "system", subtype: "background_tasks_changed", tasks: ids.map(id => ({ task_id: id, task_type: "local_bash", description: id })) } as SDKMessage;
}

/** Claude writes a complete message */
export function assistantText(text: string): SDKMessage {
  return { type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } } as SDKMessage;
}

/** A subagent's progress: the tool it used last */
export function taskProgress(description: string, lastToolName: string): SDKMessage {
  return { type: "system", subtype: "task_progress", task_id: "task1", tool_use_id: "toolu_agent", description, last_tool_name: lastToolName, usage: { total_tokens: 0, tool_uses: 1, duration_ms: 0 } } as SDKMessage;
}

/** Tool results, of Claude's own calls or (with `parentToolUseId`) of a subagent's */
export function toolResult(toolUseId: string, parentToolUseId: string | null = null): SDKMessage {
  return { type: "user", parent_tool_use_id: parentToolUseId, message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content: "ok" }] } } as SDKMessage;
}

/** Claude Code's status, with the permission mode it switched to (eg. after leaving plan mode) */
export function statusMode(permissionMode: PermissionMode): SDKMessage {
  return { type: "system", subtype: "status", status: null, permissionMode } as SDKMessage;
}

/** Claude Code's guess at the user's next prompt, sent after the result */
export function promptSuggestion(suggestion: string): SDKMessage {
  return { type: "prompt_suggestion", suggestion } as SDKMessage;
}

/** Questions as Claude's AskUserQuestion tool sends them */
export const colourQuestions = {
  questions: [
    { question: "Which colour?", header: "Colour", multiSelect: false, options: [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cool" }] },
    { question: "Which fruits?", header: "Fruits", multiSelect: true, options: [{ label: "Apple", description: "" }, { label: "Pear", description: "" }] }
  ]
};
