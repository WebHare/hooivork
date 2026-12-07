/* Writes the summary of a conversation for /resume-after-summary (see summaryresume.ts): turns its transcript into
   text and asks Haiku to summarize it, through the Agent SDK (on the user's Claude login), without tools, settings
   or a saved session. */

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import * as os from "node:os";
import { isNotFromUser, type TranscriptMessage } from "./chatmodel.ts";
import { getClaudeEnv } from "./claude.ts";
import type { QueryFunction } from "./conversations.ts";
import type { StoredUsage } from "./summaryresume.ts";

export interface Summary {
  text: string;
  /** The model that wrote it, as Claude Code named it */
  model: string;
  usage: StoredUsage;
}

/** Summarizes a transcript. Rejects when `signal` aborts, or when there is nothing to summarize */
/** `env`: Claude Code's environment, for the conversation's account (see getClaudeEnv). Defaults to the default
    account's */
export type Summarizer = (messages: readonly TranscriptMessage[], signal: AbortSignal, env?: Record<string, string>) => Promise<Summary>;

/** How much of the conversation the model gets, in characters (about a quarter as many tokens): it must fit Haiku's
    context with room to spare. Of a longer conversation the middle is left out */
export const maxTranscriptChars = 400_000;
/** Of that, how much is taken from the start: the task you set. The rest is the end: where things stand */
const startShare = 0.2;
const maxMessageChars = 12_000;
const maxToolInputChars = 400;
const maxToolResultChars = 600;
const timeoutMs = 300_000;

const systemPrompt = `You get the transcript of a conversation between a user and an AI coding assistant. The conversation got long, and will be continued by the assistant in a new session that sees only your summary, not the transcript. Write that summary.

It must let the assistant go on as if it remembered the conversation. Cover, as far as the transcript has them:
- what the user wants: the task and its goal, and every instruction, preference and correction they gave that still applies (quote the ones where the wording matters);
- what was done: the changes that were made, with the exact paths of files, names of branches, commits, commands, URLs and ids;
- what was found out or decided, and why, including approaches that were tried and dropped;
- where things stand now: what works, what is unfinished or broken, what was being worked on last;
- what is still open: questions waiting for the user, things waiting for something else, and the next steps.

Be specific and complete rather than short, but leave out what no longer matters (eg. the details of problems that were solved). Don't make anything up: if the transcript doesn't say, leave it out. Parts of a long transcript may be left out or cut short, as marked in it.

Reply with the summary only, in Markdown, in the language the user writes in. Don't address the user, don't ask questions, don't continue the conversation.`;

type Block = { type?: string; text?: string; name?: string; input?: unknown; content?: string | Block[]; is_error?: boolean };

function cut(text: string, max: number) {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}… [cut short]` : trimmed;
}

function getBlocks(msg: TranscriptMessage): Block[] {
  const content = (msg.message as { content?: string | Block[] } | undefined)?.content;
  return typeof content === "string" ? [{ type: "text", text: content }] : content ?? [];
}

/** The parts of a transcript the model reads, one per message: what the user and the assistant wrote in full (up to
    a limit), tool calls and their results cut short. Not thinking, images or what subagents did */
function describeMessages(messages: readonly TranscriptMessage[]): string[] {
  const parts: string[] = [];
  for (const msg of messages) {
    if (msg.parent_tool_use_id || (msg.type !== "user" && msg.type !== "assistant"))
      continue;
    const lines: string[] = [];
    for (const block of getBlocks(msg)) {
      if (block.type === "text" && block.text?.trim()) {
        lines.push(cut(block.text, maxMessageChars));
      } else if (block.type === "image") {
        lines.push("[image]");
      } else if (block.type === "tool_use") {
        lines.push(`[Tool call ${block.name ?? "tool"}: ${cut(JSON.stringify(block.input ?? {}), maxToolInputChars)}]`);
      } else if (block.type === "tool_result") {
        const text = typeof block.content === "string" ? block.content : (block.content ?? []).filter(part => part.type === "text").map(part => part.text ?? "").join("\n");
        lines.push(`[Tool result${block.is_error ? " (failed)" : ""}: ${cut(text, maxToolResultChars)}]`);
      }
    }
    if (!lines.length)
      continue;
    const onlyResults = lines.every(line => line.startsWith("[Tool result"));
    const who = msg.type === "assistant" ? "ASSISTANT" : onlyResults ? "" : isNotFromUser(msg) ? "NOTICE (not typed by the user)" : "USER";
    parts.push(`${who ? `${who}:\n` : ""}${lines.join("\n")}`);
  }
  return parts;
}

/** A transcript as text for the model, "" if it has nothing to summarize. Of one longer than `maxChars`, the start
    and the end are kept (whole messages) and the middle is left out, with a note saying so */
export function transcriptToText(messages: readonly TranscriptMessage[], maxChars = maxTranscriptChars): string {
  const parts = describeMessages(messages);
  const length = parts.reduce((sum, part) => sum + part.length + 2, 0);
  if (length <= maxChars)
    return parts.join("\n\n");
  const head: string[] = [];
  let used = 0;
  while (head.length < parts.length - 1 && used + parts[head.length].length <= maxChars * startShare) {
    used += parts[head.length].length + 2;
    head.push(parts[head.length]);
  }
  const tail: string[] = [];
  let index = parts.length - 1;
  //Always the last message, even if it is too long by itself
  while (index >= head.length && (!tail.length || used + parts[index].length <= maxChars)) {
    used += parts[index].length + 2;
    tail.unshift(parts[index--]);
  }
  const left = index - head.length + 1;
  return [...head, ...left > 0 ? [`[… ${left === 1 ? "1 message" : `${left} messages`} from the middle of the conversation left out here …]`] : [], ...tail].join("\n\n");
}

interface ResultUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

/** A summarizer that asks Haiku through the Agent SDK */
export function createSummarizer(query: QueryFunction): Summarizer {
  return async (messages, signal, env) => {
    const text = transcriptToText(messages);
    if (!text)
      throw new Error("the conversation has nothing to summarize yet");
    const abortController = new AbortController;
    const abort = () => abortController.abort();
    signal.addEventListener("abort", abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort();
    }, timeoutMs);
    try {
      signal.throwIfAborted();
      const turn = query({
        prompt: `<transcript>\n${text}\n</transcript>\n\nWrite the summary of this conversation.`,
        options: {
          model: "haiku",
          systemPrompt,
          tools: [],
          maxTurns: 1,
          settingSources: [],
          persistSession: false,
          cwd: os.tmpdir(),
          env: env ?? getClaudeEnv(),
          abortController
        }
      });
      let summary: Summary | null = null;
      let failure = "";
      for await (const msg of turn as AsyncIterable<SDKMessage>) {
        if (msg.type !== "result")
          continue;
        if (msg.subtype !== "success" || msg.is_error) {
          failure = msg.subtype === "success" ? msg.result || "Claude reported an error" : msg.subtype;
          continue;
        }
        const usage = msg.usage as ResultUsage | undefined;
        summary = {
          text: msg.result.trim(),
          model: Object.keys(msg.modelUsage ?? {})[0] ?? "haiku",
          usage: {
            responses: msg.num_turns || 1,
            input: usage?.input_tokens ?? 0,
            output: usage?.output_tokens ?? 0,
            cacheRead: usage?.cache_read_input_tokens ?? 0,
            cacheWrite: usage?.cache_creation_input_tokens ?? 0,
            costUsd: msg.total_cost_usd ?? 0
          }
        };
      }
      if (!summary?.text)
        throw new Error(failure || "the model gave no summary");
      return summary;
    } catch (e) {
      throw timedOut ? new Error(`the model didn't answer within ${timeoutMs / 60_000} minutes`) : e;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  };
}
