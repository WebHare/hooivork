/* What you typed in the message box but haven't sent yet: one draft per conversation, and any number of drafts for
   new conversations in the task ("Draft #1", "Draft #2", with ids "new-<hex>", see isValidNewDraftId). Kept in the task's folder
   (workspaces/<task id>/drafts.json) so it survives a crash or a reload of the browser. See "Drafts" in doc/ui.md.

   The browser saves a draft a moment after you stop typing, and right away when you switch to another conversation
   or leave the page. Writes to one task's file run one at a time and replace the file atomically */

import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { getDraftsPath, isValidConversationId, isValidNewDraftId } from "./config.ts";
import { getConversation, getTask, readState } from "./state.ts";

export interface Draft {
  text: string;
  /** The selection (or, if they're equal, the cursor position) in the text, in UTF-16 code units like the browser's */
  selectionStart: number;
  selectionEnd: number;
  selectionDirection: "forward" | "backward" | "none";
  /** A draft for a new conversation: its number, shown as "Draft #<number>", and when it was made */
  number?: number;
  created?: string;
}

/** The drafts of a task, by conversation id, or for a new conversation by its draft id ("new-<hex>") */
export type Drafts = Record<string, Draft>;

/** A draft can't be larger than this */
export const maxDraftLength = 1_000_000;

const directions: Array<Draft["selectionDirection"]> = ["forward", "backward", "none"];

/** The id of the draft that the single draft for a new conversation of older versions (stored under "") becomes. Fixed,
    so reading the file twice before it is written again gives the same id */
const legacyNewDraftId = "new-000000000000";

export function newDraftId() {
  return `new-${randomBytes(6).toString("hex")}`;
}

/** The drafts for new conversations, by draft id */
function newDrafts(drafts: Drafts) {
  return Object.entries(drafts).filter(([id]) => isValidNewDraftId(id));
}

/** Whether `number` is a valid number for a draft for a new conversation that no draft in `drafts` has yet */
function isFreeNumber(drafts: Drafts, number: unknown): number is number {
  return Number.isInteger(number) && (number as number) > 0 && (number as number) < 1e6 && !newDrafts(drafts).some(([, draft]) => draft.number === number);
}

/** The lowest number no draft for a new conversation in `drafts` has yet */
function freeNumber(drafts: Drafts) {
  const used = new Set(newDrafts(drafts).map(([, draft]) => draft.number));
  let number = 1;
  while (used.has(number))
    ++number;
  return number;
}

/** The pending writes per task, so they run one at a time */
const queues = new Map<string, Promise<unknown>>();

function enqueue<T>(taskId: string, work: () => Promise<T>): Promise<T> {
  const result = (queues.get(taskId) ?? Promise.resolve()).then(work, work);
  const settled = result.catch(() => undefined);
  queues.set(taskId, settled);
  void settled.then(() => {
    if (queues.get(taskId) === settled)
      queues.delete(taskId);
  });
  return result;
}

async function readDrafts(taskId: string): Promise<Drafts> {
  try {
    const parsed = JSON.parse(await readFile(getDraftsPath(taskId), "utf8")) as unknown;
    const drafts = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Drafts : {};
    if (Object.hasOwn(drafts, "")) { //the single draft for a new conversation of older versions
      if (!Object.hasOwn(drafts, legacyNewDraftId))
        drafts[legacyNewDraftId] = { ...drafts[""], number: freeNumber(drafts), created: new Date(0).toISOString() };
      delete drafts[""];
    }
    return drafts;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`Cannot read the drafts of task ${taskId}: ${(e as Error).message}`);
    return {};
  }
}

async function writeDrafts(taskId: string, drafts: Drafts) {
  const file = getDraftsPath(taskId);
  if (!Object.keys(drafts).length)
    return await rm(file, { force: true });
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(drafts, null, 2));
  await rename(tmp, file); //atomic replace, so a crash never leaves half a file
}

/** Check a draft from the browser, and clamp its selection to the text. A draft for a new conversation keeps the
    number and creation time it has (`stored`), or gets them from the browser, or else gets new ones */
function checkDraft(draft: Draft, newDraft?: { drafts: Drafts; stored: Draft | undefined }): Draft {
  if (typeof draft?.text !== "string")
    throw new Error("A draft needs a text");
  if (draft.text.length > maxDraftLength)
    throw new Error("This draft is too large to save");
  const clamp = (offset: unknown) => Math.max(0, Math.min(draft.text.length, Number.isInteger(offset) ? offset as number : draft.text.length));
  const selectionStart = clamp(draft.selectionStart);
  return {
    text: draft.text,
    selectionStart,
    selectionEnd: Math.max(selectionStart, clamp(draft.selectionEnd)),
    selectionDirection: directions.includes(draft.selectionDirection) ? draft.selectionDirection : "none",
    ...newDraft && {
      number: newDraft.stored?.number ?? (isFreeNumber(newDraft.drafts, draft.number) ? draft.number : freeNumber(newDraft.drafts)),
      created: newDraft.stored?.created ?? (typeof draft.created === "string" && !isNaN(Date.parse(draft.created)) ? new Date(draft.created).toISOString() : new Date().toISOString())
    }
  };
}

/** Emits "changed" (the task id) when a draft for a new conversation appears or goes away: they show in the
    task's status (see listTasks in api.ts). Emits "set" (task id, conversation or draft id, Draft) when a draft was
    written by something else than a browser (Claude's draft_new_conversation, a fork), so the browsers show it */
export const draftEvents = new EventEmitter;

/** How many drafts for new conversations the task has (their rows in the browser) */
export async function countNewConversationDrafts(taskId: string) {
  return newDrafts(await enqueue(taskId, () => readDrafts(taskId))).length;
}

/** The drafts of the task, after the writes that are still pending (eg. the one a page sent while reloading) */
export async function getDrafts(taskId: string): Promise<Drafts> {
  getTask(await readState(), taskId);
  return await enqueue(taskId, () => readDrafts(taskId));
}

/** Save the draft for a conversation of the task, or (a "new-<hex>" id) a draft for a new conversation. An empty text,
    or no draft, removes it. The task and conversation must exist: a save that arrives late doesn't bring back a draft
    for one that was removed */
export async function saveDraft(taskId: string, convId: string, draft: Draft | null) {
  const isNew = isValidNewDraftId(convId);
  if (!isNew && !isValidConversationId(convId))
    throw new Error(`Invalid conversation id '${convId}'`);
  if (draft && draft.text !== "")
    checkDraft(draft); //before waiting for the queue
  await enqueue(taskId, async () => {
    const state = await readState();
    if (isNew)
      getTask(state, taskId);
    else
      getConversation(state, taskId, convId);
    const drafts = await readDrafts(taskId);
    const existed = Object.hasOwn(drafts, convId);
    const checked = draft && draft.text !== "" ? checkDraft(draft, isNew ? { drafts, stored: drafts[convId] } : undefined) : null;
    if (checked)
      drafts[convId] = checked;
    else if (existed)
      delete drafts[convId];
    else
      return;
    await writeDrafts(taskId, drafts);
    if (isNew && existed !== Boolean(checked))
      draftEvents.emit("changed", taskId);
  });
}

/** Add a draft for a new conversation to the task, with the prompt, for the user to look at and send. It gets the
    lowest free number. Never touches the drafts that are there already. Returns its id and number */
export async function addNewConversationDraft(taskId: string, text: string) {
  if (!text.trim())
    throw new Error("The prompt is empty");
  checkDraft({ text, selectionStart: 0, selectionEnd: 0, selectionDirection: "none" });
  const id = newDraftId();
  const draft = await enqueue(taskId, async () => {
    getTask(await readState(), taskId);
    const drafts = await readDrafts(taskId);
    const added = checkDraft({ text, selectionStart: text.length, selectionEnd: text.length, selectionDirection: "none" }, { drafts, stored: undefined });
    drafts[id] = added;
    await writeDrafts(taskId, drafts);
    return added;
  });
  draftEvents.emit("changed", taskId);
  draftEvents.emit("set", taskId, id, draft);
  return { id, number: draft.number! };
}

/** Put a text in the draft of a conversation of the task (eg. a fork's, see forkConversation in api.ts), with the cursor
    at its end, and show it in the browsers */
export async function setConversationDraft(taskId: string, convId: string, text: string) {
  const draft = checkDraft({ text, selectionStart: text.length, selectionEnd: text.length, selectionDirection: "none" });
  await enqueue(taskId, async () => {
    getConversation(await readState(), taskId, convId);
    const drafts = await readDrafts(taskId);
    drafts[convId] = draft;
    await writeDrafts(taskId, drafts);
  });
  draftEvents.emit("set", taskId, convId, draft);
}

/** Remove the draft of a conversation that is removed from the task */
export async function removeDraft(taskId: string, convId: string) {
  await enqueue(taskId, async () => {
    const drafts = await readDrafts(taskId);
    if (!Object.hasOwn(drafts, convId))
      return;
    delete drafts[convId];
    await writeDrafts(taskId, drafts);
  });
}

/** Move the draft of a conversation along when it moves to another task */
export async function moveDraft(taskId: string, convId: string, targetTaskId: string) {
  const draft = await enqueue(taskId, async () => {
    const drafts = await readDrafts(taskId);
    const moving = Object.hasOwn(drafts, convId) ? drafts[convId] : undefined;
    if (moving) {
      delete drafts[convId];
      await writeDrafts(taskId, drafts);
    }
    return moving;
  });
  if (draft)
    await enqueue(targetTaskId, async () => {
      const drafts = await readDrafts(targetTaskId);
      drafts[convId] = draft;
      await writeDrafts(targetTaskId, drafts);
    });
}
