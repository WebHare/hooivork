/* What Claude wants from the user after a turn. A turn that ends normally can still be waiting for the user: Claude
   asked something in its text ("Which branch should I use?") or can't go on without them ("Log in first, then I'll
   continue"). Questions through the AskUserQuestion tool are handled while the turn runs (toolrequests.ts); this
   reads Claude's final message after the turn and asks a small model whether it waits for the user, and for what. */

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import * as os from "node:os";
import { getClaudeEnv } from "./claude.ts";
import type { QueryFunction } from "./conversations.ts";

export interface TurnOutcome {
  /** question: Claude can't continue (or finish) without the user. done: finished, or only offers optional
      follow-up work */
  kind: "question" | "done";
  /** For a question: what Claude wants, in a few words. Empty for done */
  summary: string;
}

/** Decides the outcome of a turn from Claude's final message */
export type Classifier = (finalText: string) => Promise<TurnOutcome>;

/** The model reads only the end of long messages: that's where the question is */
const maxTextLength = 4000;
const maxSummaryLength = 80;
const timeoutMs = 60_000;

const systemPrompt = `You read the final message of an AI coding assistant at the end of its turn, and decide whether it is waiting for the user.

Answer QUESTION if the assistant cannot continue or finish the task without the user: it asks a question that must be answered, asks for a decision or approval, or asks the user to do something first (log in, provide a file, run a command).
Answer DONE if it finished, or reports a result and only offers optional further work ("Want me to also ...?", "Let me know if ...").

Reply with exactly two lines and nothing else:
line 1: QUESTION or DONE
line 2: for QUESTION, what the assistant wants from the user in at most 10 words, in the language of the message; for DONE, leave it empty`;

/** Parse the model's answer. Anything unexpected counts as done: an indicator that's wrongly quiet is better than
    one that's wrongly asking for attention */
export function parseOutcome(answer: string): TurnOutcome {
  const [first = "", ...rest] = answer.trim().split("\n");
  if (first.trim().replace(/[^A-Za-z]/g, "").toUpperCase() !== "QUESTION")
    return { kind: "done", summary: "" };
  let summary = rest.join(" ").replace(/\s+/g, " ").trim();
  if (summary.length > maxSummaryLength)
    summary = summary.slice(0, maxSummaryLength - 1).trimEnd() + "…";
  return { kind: "question", summary };
}

/** A classifier that asks Haiku through the Agent SDK (on the user's Claude login), without tools, settings or a
    saved session */
export function createClassifier(query: QueryFunction): Classifier {
  return async finalText => {
    const text = finalText.trim();
    if (!text)
      return { kind: "done", summary: "" };
    const abortController = new AbortController;
    const timer = setTimeout(() => abortController.abort(), timeoutMs);
    try {
      const prompt = `<final_message>\n${text.length > maxTextLength ? "…" + text.slice(-maxTextLength) : text}\n</final_message>`;
      const turn = query({
        prompt,
        options: {
          model: "haiku",
          systemPrompt,
          tools: [],
          maxTurns: 1,
          settingSources: [],
          persistSession: false,
          cwd: os.tmpdir(),
          env: getClaudeEnv(),
          abortController
        }
      });
      let answer = "";
      for await (const msg of turn as AsyncIterable<SDKMessage>)
        if (msg.type === "result" && msg.subtype === "success" && !msg.is_error)
          answer = msg.result;
      return parseOutcome(answer);
    } finally {
      clearTimeout(timer);
    }
  };
}
