/* /resume-after-summary: go on with a conversation in a new Claude session that starts from a summary of the old
   one, so a long (expensive) context is replaced by a short one. See "Resuming after a summary" in
   doc/conversations.md.

   Here: the command, the message the new session starts with, and what is kept of each time it was done. The summary
   itself is written by summarizer.ts, the turn is run by conversations.ts and the chat shows it as one step
   (chatmodel.ts). */

import type { ServerCommand } from "./commands.ts";
import type { UsageAmount } from "./turnusage.ts";

/** Tokens and cost of some responses together, as kept in workspaces.yml */
export interface StoredUsage {
  responses: number;
  /** Input tokens that weren't read from or written to the cache */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** In dollars */
  costUsd: number;
  /** The models whose responses aren't in the cost: their prices aren't known */
  unpricedModels?: string[];
}

/** One time a conversation went on in a new Claude session after a summary */
export interface SummaryResume {
  /** When (ISO date) */
  at: string;
  /** The Claude session that was summarized. Its transcript stays where Claude Code keeps it */
  sessionId: string;
  /** What the conversation had used before the summary: all turns of that session (estimated from its transcript,
      see turnusage.ts), and what came before an earlier summary and that summary itself, if there was one */
  before: StoredUsage;
  /** The model that wrote the summary, as Claude Code named it */
  model: string;
  /** What writing the summary used, with the cost as Claude Code reported it */
  summary: StoredUsage;
}

export const resumeAfterSummaryCommand = "/resume-after-summary";

/** The command (see hooivork.yaml): only on its own, a longer message goes to Claude. Without images or files: those
    are for after the summary */
export const resumeAfterSummary: ServerCommand = ({ images, files, conversations }) => {
  if (images.length || files.length)
    throw new Error(`${resumeAfterSummaryCommand} can't take images or files: send them with your next message`);
  return {
    check: conversation => conversations.checkCanSummarize(conversation),
    run: turn => conversations.startSummaryResume({ ...turn, prompt: turn.prompt.trim() })
  };
};

const promptIntro = "This conversation continues an earlier one, which was replaced by the summary below to shorten the context.";
const summaryOpen = "<summary>";
const summaryClose = "</summary>";
const promptOutro = "Reply with a short recap of where we are, and one line about what's next, so the user knows how to resume the conversation. Don't start on any work yet: wait for the user's next message.";

/** The message the new session starts with: the summary, and what Claude should answer */
export function getResumePrompt(summary: string) {
  return `${promptIntro} The earlier messages are no longer in your context: this summary of the previous conversation is all you have of it. We intend to continue it.\n\n${summaryOpen}\n${summary.trim()}\n${summaryClose}\n\n${promptOutro}`;
}

/** The summary in a message made by getResumePrompt, null if it isn't one */
export function parseResumePrompt(text: string): string | null {
  const trimmed = text.trim();
  const start = trimmed.indexOf(`\n${summaryOpen}\n`);
  const end = trimmed.lastIndexOf(`\n${summaryClose}`);
  if (!trimmed.startsWith(promptIntro) || start < 0 || end < start)
    return null;
  return trimmed.slice(start + summaryOpen.length + 2, end).trim();
}

export function toStoredUsage(amount: UsageAmount): StoredUsage {
  return {
    responses: amount.responses,
    input: amount.input,
    output: amount.output,
    cacheRead: amount.cacheRead,
    cacheWrite: amount.cacheWrite,
    costUsd: amount.costUsd,
    ...amount.unpricedModels.length ? { unpricedModels: [...amount.unpricedModels] } : {}
  };
}

function addUsage(a: StoredUsage, b: StoredUsage): StoredUsage {
  const unpriced = [...new Set([...a.unpricedModels ?? [], ...b.unpricedModels ?? []])];
  return {
    responses: a.responses + b.responses,
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    costUsd: a.costUsd + b.costUsd,
    ...unpriced.length ? { unpricedModels: unpriced } : {}
  };
}

/** The summaries the conversation went on from, oldest first: those of another session than the current. (One of
    the current session is of an attempt whose new session never started) */
export function getAppliedResumes(conv: { sessionId: string; summaryResumes?: SummaryResume[] }): SummaryResume[] {
  return (conv.summaryResumes ?? []).filter(resume => resume.sessionId !== conv.sessionId);
}

/** The summary the conversation's current session started from, if any */
export function getAppliedResume(conv: { sessionId: string; summaryResumes?: SummaryResume[] }): SummaryResume | undefined {
  return getAppliedResumes(conv).at(-1);
}

/** A Claude session a conversation ran in */
export interface ConversationSession {
  sessionId: string;
  /** The summary it started from (its first message), if it started from one */
  resume?: SummaryResume;
  /** The session the conversation is in now: the others were summarized, and are only shown */
  current: boolean;
}

/** The Claude sessions of a conversation, oldest first: the ones that were summarized, then the current one. The
    chat shows them all, one after the other */
export function getConversationSessions(conv: { sessionId: string; summaryResumes?: SummaryResume[] }): ConversationSession[] {
  const resumes = getAppliedResumes(conv);
  return [...resumes.map(resume => resume.sessionId), conv.sessionId].map((sessionId, idx) => ({
    sessionId,
    ...idx > 0 ? { resume: resumes[idx - 1] } : {},
    current: idx === resumes.length
  }));
}

/** Record that the conversation's current session was summarized, to go on in a new one. `sessionUsage`: what that
    session used. Returns the new list for `summaryResumes` */
export function addSummaryResume(conv: { sessionId: string; summaryResumes?: SummaryResume[] }, sessionUsage: StoredUsage, summary: { model: string; usage: StoredUsage }, at = new Date): SummaryResume[] {
  const earlier = (conv.summaryResumes ?? []).filter(resume => resume.sessionId !== conv.sessionId);
  const previous = earlier.at(-1);
  const before = previous ? addUsage(addUsage(previous.before, previous.summary), sessionUsage) : sessionUsage;
  return [...earlier, { at: at.toISOString(), sessionId: conv.sessionId, before, model: summary.model, summary: summary.usage }];
}
