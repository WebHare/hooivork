/* "Left for you": a short list, per conversation, of steps only the user can do, which Claude leaves when it finishes
   (eg. store a secret in a password manager, run a command on a server). It is shown as rows above the message box,
   where the user marks a step Done or ignores it.

   Claude adds steps with its leave_for_user tool, looks at the list with list_left_for_user and removes a step that
   is no longer needed with remove_left_for_user (tools.ts). Which steps the user did reaches Claude in a note with the
   user's next message (getLeftNote), once: a click never starts a turn. Claude isn't told about the steps the user
   ignored: those only leave the list. The list doesn't change the
   conversation's status: a conversation with steps left is still Done.

   The steps are stored with their conversation (Conversation.leftForUser in state.ts), so they move along with it
   and go when it is removed. See "Left for you" in doc/conversations.md */

import { randomBytes } from "node:crypto";
import { findConversation, findConversationWorkspace, readState, updateState, type Conversation, type HooivorkState, type LeftItem } from "./state.ts";

/** A step can be at most this long: it is one line in a row */
export const maxLeftTextLength = 200;
/** A conversation can have at most this many open steps: the list must stay short enough to act on */
export const maxOpenLeftItems = 10;
/** Of the steps the user handled, this many are kept (the newest) */
const maxHandledLeftItems = 30;

export type LeftOutcome = NonNullable<LeftItem["outcome"]>;

function newLeftItemId() {
  return randomBytes(6).toString("hex");
}

export function isValidLeftItemId(id: unknown): id is string {
  return typeof id === "string" && /^[0-9a-f]{12}$/.test(id);
}

/** The steps of a conversation that the user hasn't done or ignored */
export function openLeftItems(conv: Pick<Conversation, "leftForUser">): LeftItem[] {
  return (conv.leftForUser ?? []).filter(item => !item.outcome);
}

/** The text of a step as it is stored: one line. Throws if there is none, or too much */
export function checkLeftText(text: unknown): string {
  if (typeof text !== "string")
    throw new Error("A step must be text");
  const line = text.replace(/\s+/g, " ").trim();
  if (!line)
    throw new Error("A step can't be empty: say what the user has to do");
  if (line.length > maxLeftTextLength)
    throw new Error(`A step can be at most ${maxLeftTextLength} characters (this one has ${line.length}): one line that says what to do. The details belong in your reply`);
  return line;
}

/** To tell that two steps are the same */
function normalize(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** The conversation in `state`, if steps can be added to it or changed. Throws otherwise */
function getOpenConversation(state: HooivorkState, convId: string): Conversation {
  const conv = findConversation(state, convId);
  if (!conv)
    throw new Error("This conversation no longer exists");
  if (findConversationWorkspace(state, convId)?.archived)
    throw new Error("This workspace is archived: unarchive it first");
  if (conv.archived)
    throw new Error("This conversation is archived: unarchive it first");
  return conv;
}

function findLeftItem(conv: Conversation, itemId: unknown): LeftItem {
  if (!isValidLeftItemId(itemId))
    throw new Error(`Invalid id '${String(itemId)}' of a step`);
  const item = conv.leftForUser?.find(i => i.id === itemId);
  if (!item)
    throw new Error(`There is no step with id '${itemId}' on this conversation's list (anymore)`);
  return item;
}

/** Drop the oldest steps the user handled, once there are too many. Not the ones Claude still has to be told about */
function prune(conv: Conversation) {
  const items = conv.leftForUser ?? [];
  const droppable = items.filter(item => item.outcome === "ignored" || (item.outcome && item.told === item.outcome));
  const drop = new Set(droppable.slice(0, Math.max(droppable.length - maxHandledLeftItems, 0)));
  if (drop.size)
    conv.leftForUser = items.filter(item => !drop.has(item));
  if (!conv.leftForUser?.length)
    delete conv.leftForUser;
}

/** A step that wasn't added, and why */
export interface SkippedLeftItem {
  text: string;
  /** open: it is on the list already. done, ignored: the user handled that same step before */
  reason: "open" | LeftOutcome;
}

/** Add steps to a conversation's list (Claude's leave_for_user tool). A step that is open on the list already, or
    that the user did or ignored before, isn't added again (`skipped`). Throws, adding none, if a text isn't valid
    or the list would get more than `maxOpenLeftItems` open steps */
export async function addLeftItems(convId: string, texts: readonly unknown[]): Promise<{ added: LeftItem[]; skipped: SkippedLeftItem[]; open: number }> {
  if (!Array.isArray(texts) || !texts.length)
    throw new Error("Give at least one step");
  const lines = texts.map(checkLeftText);
  return await updateState(state => {
    const conv = getOpenConversation(state, convId);
    const items = conv.leftForUser ?? [];
    const added: LeftItem[] = [];
    const skipped: SkippedLeftItem[] = [];
    for (const text of lines) {
      //The newest one that says the same: what the user last did with it counts
      const same = [...items, ...added].findLast(item => normalize(item.text) === normalize(text));
      if (same)
        skipped.push({ text, reason: same.outcome ?? "open" });
      else
        added.push({ id: newLeftItemId(), text, added: new Date().toISOString() });
    }
    const open = openLeftItems(conv).length;
    if (open + added.length > maxOpenLeftItems)
      throw new Error(`Not added: the list would get ${open + added.length} open steps, and it can have at most ${maxOpenLeftItems}. It already has ${open}: look at it with list_left_for_user, remove what is no longer needed with remove_left_for_user, and only leave the steps that really matter`);
    if (added.length)
      conv.leftForUser = [...items, ...added];
    return { added, skipped, open: open + added.length };
  });
}

/** Take steps off a conversation's list (Claude's remove_left_for_user tool): they are no longer needed, or the user
    said they did them. Throws, removing none, if one of them isn't on the list */
export async function removeLeftItems(convId: string, itemIds: readonly unknown[]): Promise<LeftItem[]> {
  if (!Array.isArray(itemIds) || !itemIds.length)
    throw new Error("Give the id of at least one step");
  return await updateState(state => {
    const conv = getOpenConversation(state, convId);
    const removed = [...new Set(itemIds)].map(id => findLeftItem(conv, id));
    conv.leftForUser = conv.leftForUser!.filter(item => !removed.includes(item));
    if (!conv.leftForUser.length)
      delete conv.leftForUser;
    return removed;
  });
}

/** The user marks a step done or ignores it, or puts it back on the list (`outcome` null). Never starts a turn:
    Claude is told what is done with the user's next message (getLeftNote) */
export async function setLeftOutcome(workspaceId: string, convId: string, itemId: unknown, outcome: LeftOutcome | null) {
  if (outcome !== null && outcome !== "done" && outcome !== "ignored")
    throw new Error(`Invalid outcome '${String(outcome)}'`);
  await updateState(state => {
    const conv = getOpenConversation(state, convId);
    if (findConversationWorkspace(state, convId)?.id !== workspaceId)
      throw new Error(`No such conversation '${convId}'`);
    const item = findLeftItem(conv, itemId);
    if (outcome) {
      item.outcome = outcome;
      item.handled = new Date().toISOString();
    } else {
      if (openLeftItems(conv).length >= maxOpenLeftItems && item.outcome)
        throw new Error(`The list can have at most ${maxOpenLeftItems} open steps`);
      delete item.outcome;
      delete item.handled;
    }
    prune(conv);
  });
}

/** The steps of a conversation, for Claude's list_left_for_user tool */
export async function listLeftItems(convId: string): Promise<LeftItem[]> {
  const conv = findConversation(await readState(), convId);
  if (!conv)
    throw new Error("This conversation no longer exists");
  return conv.leftForUser ?? [];
}

/* Telling Claude what the user did with the steps: a note that goes along with the user's next message, like the
   one about the messages a conversation sent (see formatSenderNote in inbox.ts). The chat recognizes it
   (parseConversationMessages) and shows a line instead of the note */

export const leftNoteTag = "hooivork-left-for-you-note";

/** What a note tells about a step: the user did it, or put it back ("open") */
type ToldState = "done" | "open";

/** What a note told about which steps, to record once it was sent (markLeftTold) */
export type LeftNoteItems = Array<{ id: string; state: ToldState }>;

const toldTexts: Record<ToldState, string> = {
  done: "the user marked it done",
  open: "it is open on the list again: the user put it back"
};

function escapeBody(text: string) {
  return text.replaceAll(`</${leftNoteTag}`, `<\\/${leftNoteTag}`);
}

/** The note for Claude about the steps whose state it wasn't told yet */
function formatLeftNote(items: ReadonlyArray<{ id: string; text: string; state: ToldState }>) {
  const lines = items.map(item => `- [${item.id}] "${item.text}": ${toldTexts[item.state]}`);
  return `<${leftNoteTag}>\nHooivork: what the user did with steps you left for them with leave_for_user, since you were last told. For your information only: it is not a request, so don't reply to it.\n${escapeBody(lines.join("\n"))}\n</${leftNoteTag}>`;
}

/** The note for the user's next message in conversation `convId`: which steps they did (or put back) since Claude
    was last told. Nothing about the steps they ignored. Null if there is nothing to tell. It doesn't count as told yet: call markLeftTold once the message was sent,
    so a message that fails to send doesn't lose it */
export async function getLeftNote(convId: string): Promise<{ note: string; items: LeftNoteItems } | null> {
  const conv = findConversation(await readState(), convId);
  const pending: Array<{ id: string; text: string; state: ToldState }> = [];
  for (const { id, text, outcome, told } of conv?.leftForUser ?? [])
    if (outcome !== "ignored" && (outcome ?? "open") !== (told ?? "open"))
      pending.push({ id, text, state: outcome ?? "open" });
  if (!pending.length)
    return null;
  return { note: formatLeftNote(pending), items: pending.map(({ id, state }) => ({ id, state })) };
}

/** The note went to Claude with a message: it was told about these steps */
export async function markLeftTold(convId: string, items: LeftNoteItems) {
  if (!items.length)
    return;
  await updateState(state => {
    const conv = findConversation(state, convId);
    if (!conv?.leftForUser)
      return;
    for (const { id, state: told } of items) {
      const item = conv.leftForUser.find(i => i.id === id);
      if (!item)
        continue;
      if (told === "open")
        delete item.told;
      else
        item.told = told;
    }
    prune(conv);
  });
}

const notePattern = new RegExp(`\\s*<${leftNoteTag}>\\n([\\s\\S]*?)\\n</${leftNoteTag}>`, "g");

/** Take the notes about steps out of a text that was sent to Claude: what is left of the text, and the ids of the
    steps the notes were about. For a message that goes back to the message box (a fork, a cancelled message) */
export function splitLeftNote(text: string): { text: string; ids: string[] } {
  const ids: string[] = [];
  const rest = text.replace(notePattern, (_, body: string) => {
    ids.push(...[...body.matchAll(/^- \[([0-9a-f]{12})\]/gm)].map(match => match[1]));
    return "";
  });
  return { text: ids.length || rest !== text ? rest.trim() : text, ids };
}

/** A message with a note about these steps was taken back before Claude read it: Claude is told about them again
    with the next message, whatever their state is then */
export async function untellLeft(convId: string, ids: readonly string[]) {
  if (!ids.length)
    return;
  await updateState(state => {
    const conv = findConversation(state, convId);
    for (const item of conv?.leftForUser ?? [])
      if (ids.includes(item.id))
        item.told = "unknown";
  });
}
