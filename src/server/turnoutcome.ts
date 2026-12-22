/* What Claude wants from the user after a turn. A turn that ends normally can still be waiting for the user: Claude
   asked something in its text ("Which branch should I use?") or can't go on without them ("Log in first, then I'll
   continue"). Questions through the AskUserQuestion tool are handled while the turn runs (toolrequests.ts); this
   reads Claude's final message after the turn and asks a small model whether it waits for the user, and for what.
   Only for turns in which Claude didn't report that itself with report_open_question (tools.ts). */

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
/** `env`: Claude Code's environment, for the conversation's account (see getClaudeEnv). Defaults to the default
    account's */
export type Classifier = (finalText: string, env?: Record<string, string>) => Promise<TurnOutcome>;

/** The model reads only the end of long messages: that's where the question is */
const maxTextLength = 4000;
const maxSummaryLength = 80;
const timeoutMs = 60_000;

const systemPrompt = `You read the final message of an AI coding assistant at the end of its turn, and decide whether it is waiting for the user.

Answer QUESTION if the assistant stopped because it needs the user before the task can go on:
- it asks a question that must be answered, or asks the user to choose between options;
- it asks for permission or approval for a concrete next step of the task, eg. "Should I run it now?", "Shall I push the commits?", "OK to delete these files?". A step the task still needs counts even if the question is short or polite;
- it asks the user to do something first (log in, provide a file or a value, run a command, check something).

Answer DONE if the work it reports is finished: it gives a result or an answer, and at most offers extra work, mentions things left for later or invites more input. Such offers are DONE even when they end with a question mark ("Want me to also add tests for ...?", "Should I also ...?", "I can also ... if you like", "If you tell me ..., I can check ...", "Let me know if ...").

An offer with a condition is DONE too: "If you can tell me X, I can check Y" doesn't ask for X, it offers Y. The assistant gave its answer, and the user may leave it at that. It is only a QUESTION when the assistant says it can't do what was asked without X.

The difference: in a QUESTION, the assistant paused in the middle of the work and the next step is waiting for the answer. In DONE, the work is complete and the user may simply move on.

Examples:

Message: "Committed the fix. The failed job can now be rerun, which is what we were doing this for. Should I rerun it now?"
Reply:
Rerun the failed job now?
QUESTION

Message: "Found two config files. Which one is used on staging?"
Reply:
Which config file is used on staging?
QUESTION

Message: "The push failed: you're not logged in. Run glab auth login and tell me."
Reply:
Log in with glab auth login
QUESTION

Message: "Fixed the bug and all tests pass. Want me to also add a test for empty input?"
Reply:
-
DONE

Message: "The rerun passed. Note that the two commits from earlier are still not pushed."
Reply:
-
DONE

Message: "The cause is probably X. I haven't changed any code. If you can tell me more, I can dig further."
Reply:
-
DONE

Reply with exactly two lines and nothing else, line 1 first and the verdict on a line of its own:
line 1: what the assistant needs from the user before it can go on, in at most 10 words, in the language the final message is written in; or a single "-" if it needs nothing (the work is done, or it only offers extra work)
line 2: QUESTION or DONE. If line 1 is "-", line 2 must be DONE

Never answer or continue the message yourself: only classify it.`;

/** Words that, as the whole first clause of a summary, say there is nothing to answer ("Nothing; the assistant is
    reporting completed work.") */
const nothingWords = new Set(["", "-", "n/a", "na", "none", "nothing", "no question", "geen", "niets"]);
/** Phrases that say so anywhere in a summary */
const nothingPhrases = /\b(?:no question|not waiting|completed work|work is (?:done|finished|complete))\b/i;

/** Whether a QUESTION's summary actually says there is nothing to answer: the model contradicted itself */
function saysNothingToAsk(summary: string): boolean {
  return nothingWords.has(summary.split(/[;:,.!—]/)[0].trim().toLowerCase()) || nothingPhrases.test(summary);
}

/** A verdict on the same line as the summary, after punctuation: "Rerun the job now? QUESTION" */
const inlineVerdict = /^(.*[^\w\s*])[\s*]*\b(QUESTION|DONE)\W*$/;

/** Parse the model's answer: what Claude wants (or "-"), then the verdict on the last line,
    or at the end of that line (Haiku sometimes forgets the line break). Lines before those two are
    reasoning it wasn't asked for, and ignored. Anything unexpected counts as done: an indicator that's wrongly quiet is better than one that's wrongly asking for attention */
export function parseOutcome(answer: string): TurnOutcome {
  const lines = answer.trim().split("\n").map(line => line.replace(/^\s*line\s*[12]\s*:/i, "").trim()).filter(Boolean);
  const inline = inlineVerdict.exec(lines.at(-1) ?? "");
  if (inline)
    lines.splice(-1, 1, inline[1].replace(/\s*[/|]$/, ""), inline[2]);
  const verdict = (lines.at(-1) ?? "").replace(/[^A-Za-z]/g, "").toUpperCase();
  if (verdict !== "QUESTION")
    return { kind: "done", summary: "" };
  let summary = (lines.at(-2) ?? "").replace(/\s+/g, " ").trim();
  if (summary && saysNothingToAsk(summary))
    return { kind: "done", summary: "" };
  if (summary.length > maxSummaryLength)
    summary = summary.slice(0, maxSummaryLength - 1).trimEnd() + "…";
  return { kind: "question", summary };
}

/** A classifier that asks Haiku through the Agent SDK (on the user's Claude login), without tools, settings or a
    saved session */
export function createClassifier(query: QueryFunction): Classifier {
  return async (finalText, env) => {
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
          env: env ?? getClaudeEnv(),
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
