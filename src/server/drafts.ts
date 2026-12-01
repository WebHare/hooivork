/* What you typed in the message box but haven't sent yet: one draft per conversation, and one for the task itself
   (the message box with no conversation selected, which starts a new conversation). Kept in the task's folder
   (workspaces/<task id>/drafts.json) so it survives a crash or a reload of the browser. See "Drafts" in doc/ui.md.

   The browser saves a draft a moment after you stop typing, and right away when you switch to another conversation
   or leave the page. Writes to one task's file run one at a time and replace the file atomically */

import { EventEmitter } from "node:events";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { getDraftsPath, isValidConversationId } from "./config.ts";
import { getConversation, getTask, readState } from "./state.ts";

export interface Draft {
  text: string;
  /** The selection (or, if they're equal, the cursor position) in the text, in UTF-16 code units like the browser's */
  selectionStart: number;
  selectionEnd: number;
  selectionDirection: "forward" | "backward" | "none";
}

/** The drafts of a task, by conversation id. "" is the draft for a new conversation */
export type Drafts = Record<string, Draft>;

/** A draft can't be larger than this */
export const maxDraftLength = 1_000_000;

const directions: Array<Draft["selectionDirection"]> = ["forward", "backward", "none"];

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
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Drafts : {};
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

/** Check a draft from the browser, and clamp its selection to the text */
function checkDraft(draft: Draft): Draft {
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
    selectionDirection: directions.includes(draft.selectionDirection) ? draft.selectionDirection : "none"
  };
}

/** Emits "changed" (the task id) when a task's draft for a new conversation appears or goes away: it shows in the
    task's status (see listTasks in api.ts). Emits "set" (task id, conversation id, Draft) when a draft was written
    by something else than a browser (Claude's draft_new_conversation), so the browsers show it */
export const draftEvents = new EventEmitter;

/** Whether the task has a draft for a new conversation (its (New) row in the browser) */
export async function hasNewConversationDraft(taskId: string) {
  return Object.hasOwn(await enqueue(taskId, () => readDrafts(taskId)), "");
}

/** The drafts of the task, after the writes that are still pending (eg. the one a page sent while reloading) */
export async function getDrafts(taskId: string): Promise<Drafts> {
  getTask(await readState(), taskId);
  return await enqueue(taskId, () => readDrafts(taskId));
}

/** Save the draft for a conversation of the task (convId "": for a new conversation). An empty text, or no draft,
    removes it. The task and conversation must exist: a save that arrives late doesn't bring back a draft for one
    that was removed */
export async function saveDraft(taskId: string, convId: string, draft: Draft | null) {
  if (convId !== "" && !isValidConversationId(convId))
    throw new Error(`Invalid conversation id '${convId}'`);
  const checked = draft && draft.text !== "" ? checkDraft(draft) : null;
  await enqueue(taskId, async () => {
    const state = await readState();
    if (convId)
      getConversation(state, taskId, convId);
    else
      getTask(state, taskId);
    const drafts = await readDrafts(taskId);
    const existed = Object.hasOwn(drafts, convId);
    if (checked)
      drafts[convId] = checked;
    else if (existed)
      delete drafts[convId];
    else
      return;
    await writeDrafts(taskId, drafts);
    if (convId === "" && existed !== Boolean(checked))
      draftEvents.emit("changed", taskId);
  });
}

/** Put a prompt in the task's draft for a new conversation (its (New) row), for the user to look at and send. Never
    replaces what the user typed: throws if the task already has a draft for a new conversation */
export async function setNewConversationDraft(taskId: string, text: string) {
  if (!text.trim())
    throw new Error("The prompt is empty");
  const draft = checkDraft({ text, selectionStart: text.length, selectionEnd: text.length, selectionDirection: "none" });
  await enqueue(taskId, async () => {
    getTask(await readState(), taskId);
    const drafts = await readDrafts(taskId);
    if (Object.hasOwn(drafts, ""))
      throw new Error("This workspace already has a draft for a new conversation, which the user may be writing. It was left as it is: ask the user to send or discard it first.");
    drafts[""] = draft;
    await writeDrafts(taskId, drafts);
  });
  draftEvents.emit("changed", taskId);
  draftEvents.emit("set", taskId, "", draft);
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
