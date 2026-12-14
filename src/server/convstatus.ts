/* The status of a conversation (Working, Has a question, Done, …), as the conversation lists show it and Claude's
   list_conversations tool tells it, and what follows from it: whether it waits for the user, can be dismissed or
   archived. Also archiving and unarchiving a conversation, for the API and Claude's archive_conversation tool */

import type { ConversationRunner, LiveState } from "./conversations.ts";
import { openBlockers } from "./blockers.ts";
import { getInboxSummary, type InboxSummary } from "./inbox.ts";
import { getConversation, getWorkspace, readState, updateState, type Blocker, type Conversation, type TurnState } from "./state.ts";

export type StatusKey = "resume" | "working" | "input" | "question" | "unblocked" | "message" | "unread" | "background" | "blocked" | "done" | "dismissed" | "error" | "new" | "archived" | "draft";

export const statusLabels: Record<StatusKey, string> = {
  resume: "Resume",
  working: "Working",
  input: "Needs your input",
  question: "Has a question",
  unblocked: "Unblocked",
  message: "Message waiting",
  unread: "Unread",
  background: "Background task",
  blocked: "Blocked",
  done: "Done",
  dismissed: "Dismissed",
  error: "Error",
  new: "Not started",
  archived: "Archived",
  draft: "Draft"
};

/** What a turn cut off by a restart was doing, after "Resume - " */
const resumeLabels: Record<TurnState, string> = {
  working: "Working",
  input: "Needed input",
  error: "Error"
};

/** What the statuses need from the runner: whether Claude Code runs for a conversation, and what it does */
export type StatusSource = Pick<ConversationRunner, "getLive" | "hasRun">;

/** A resolved or stopped blocker that waits for you */
const isEnded = (blocker: Blocker) => blocker.state === "resolved" || blocker.state === "stopped";

/** `messages`: how many messages from other conversations wait in it (see inbox.ts) */
function getStatus(conv: Conversation, live: LiveState, hasRun: boolean, messages: number): StatusKey {
  if (live.requests.length)
    return "input";
  if (live.running)
    return "working";
  if (live.error)
    return "error";
  if (conv.turnState && !hasRun)
    return "resume";
  if (conv.question)
    return "question";
  const blockers = openBlockers(conv);
  if (blockers.some(isEnded))
    return "unblocked";
  if (blockers.some(b => b.state === "proposed")) //you have to accept or reject it
    return "question";
  if (messages) //you send it along or dismiss it
    return "message";
  if (live.background.length)
    return "background";
  if (blockers.some(b => b.state === "active"))
    return "blocked";
  if (conv.dismissed)
    return "dismissed";
  return conv.sessionId ? "done" : "new";
}

/** The statuses that a message you started typing in the conversation's message box (its draft) turns into Draft:
    the conversation waits for that message. It goes back when you send it or clear the message box */
const draftable: StatusKey[] = ["done", "dismissed", "new"];

/** The status as the lists show it: Draft instead of Done, Dismissed or Not started when the conversation's draft
    has text. Not used for what you can do with it (dismiss, archive) */
export function withDraft<T extends { status: StatusKey; label: string; detail: string }>(status: T, hasDraft: boolean): T {
  return hasDraft && draftable.includes(status.status) ? { ...status, status: "draft", label: statusLabels.draft, detail: "" } : status;
}

/** The status of a Claude conversation, with its label and detail: what Claude wants, what the background tasks do,
    the summaries of the blockers, or where the messages that wait in it come from (`inbox`, see getInboxSummary) */
export function getClaudeStatus(conv: Conversation, conversations: StatusSource, inbox: InboxSummary) {
  const live = conversations.getLive(conv.id);
  const messages = inbox.get(conv.id);
  const status = getStatus(conv, live, conversations.hasRun(conv.id), messages?.count ?? 0);
  const blockers = openBlockers(conv);
  const active = blockers.filter(b => b.state === "active");
  const label = status === "resume" ? `Resume - ${resumeLabels[conv.turnState!]}`
    : status === "background" && live.background.length > 1 ? `${live.background.length} background tasks`
    : status === "unblocked" && !blockers.some(b => b.state === "resolved") ? "Blocker stopped"
    : status === "blocked" && active.length > 1 ? `${active.length} blockers`
    : status === "message" && messages!.count > 1 ? `${messages!.count} messages waiting`
    : statusLabels[status];
  const detail = status === "question" ? conv.question ?? `accept blocker ${blockers.find(b => b.state === "proposed")?.summary ?? ""}`
    : status === "background" ? live.background.join("; ")
    : status === "unblocked" ? blockers.filter(isEnded).map(b => b.summary).join("; ")
    : status === "blocked" ? active.map(b => b.summary).join("; ")
    : status === "message" ? `from ${messages!.sources.join(", ")}`
    : "";
  return { status, label, detail, live };
}

/** You can dismiss what a conversation wants from you: a question, a request, a turn to resume, or a resolved or
    stopped blocker */
export const dismissable: StatusKey[] = ["resume", "input", "question", "unblocked"];

/** You can archive a conversation that is done (also when dismissed) */
export const archivable: StatusKey[] = ["done", "dismissed"];

/** The statuses with which a conversation waits for you: a turn to resume, a permission request, a question, an
    ended blocker or a message from another conversation */
export const waitingStatuses: StatusKey[] = ["resume", "input", "question", "unblocked", "message"];

/** A conversation waits for you when it has one of those statuses, or when it is unread and not working */
export function isWaiting(status: StatusKey, unread: boolean) {
  return waitingStatuses.includes(status) || (unread && status !== "working");
}

/** Archive a conversation that is Done or Dismissed. It is then read-only (nothing can be sent to it, its settings
    can't change) and the UI hides it unless archived ones are shown. It no longer counts for the workspace's status,
    and isn't unread. Returns false if it was archived already */
export async function archiveConversation(conversations: StatusSource, workspaceId: string, convId: string): Promise<boolean> {
  const state = await readState();
  const conv = getConversation(state, workspaceId, convId);
  if (conv.archived)
    return false;
  if (getWorkspace(state, workspaceId).archived)
    throw new Error("This workspace is archived: unarchive it first");
  if (!archivable.includes(getClaudeStatus(conv, conversations, await getInboxSummary()).status))
    throw new Error("Only a conversation that is Done or Dismissed can be archived");
  await updateState(state => {
    const found = getConversation(state, workspaceId, convId);
    found.archived = new Date().toISOString();
    delete found.unread;
  });
  return true;
}

/** Make an archived conversation normal again: it is Done or Dismissed as before. Returns false if it wasn't archived */
export async function unarchiveConversation(workspaceId: string, convId: string): Promise<boolean> {
  return await updateState(state => {
    if (getWorkspace(state, workspaceId).archived)
      throw new Error("This workspace is archived: unarchive it first");
    const conv = getConversation(state, workspaceId, convId);
    if (!conv.archived)
      return false;
    delete conv.archived;
    return true;
  });
}
