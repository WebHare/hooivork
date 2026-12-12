/* What you typed in the message box but haven't sent yet: one draft per conversation, and any number of drafts for
   new conversations in the workspace ("Draft #1", "Draft #2", with ids "new-<hex>", see isValidNewDraftId). Kept in the workspace's folder
   (workspaces/<workspace id>/drafts.json) so it survives a crash or a reload of the browser. See "Drafts" in doc/ui.md.

   A draft for a new conversation can have files attached (only Claude's draft_new_conversation attaches them): copies
   in workspaces/<workspace id>/drafts/<draft id>/, listed in the draft. Sending the draft moves them to the new
   conversation (conversations/<conversation id>.files/, see takeDraft), discarding it deletes them.

   The browser saves a draft a moment after you stop typing, and right away when you switch to another conversation
   or leave the page. Writes to one workspace's file run one at a time and replace the file atomically */

import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { getConversationFilesDir, getDraftFilesDir, getDraftsPath, isValidConversationId, isValidNewDraftId } from "./config.ts";
import { getConversation, getWorkspace, readState } from "./state.ts";
import { sniffImageType } from "./imagetool.ts";
import { describeSentFiles } from "./promptfiles.ts";
import { maxImageBytes, maxPromptImages, type PromptImage } from "../shared/images.ts";
import type { DraftFile } from "../shared/protocol.ts";

export interface Draft {
  text: string;
  /** The selection (or, if they're equal, the cursor position) in the text, in UTF-16 code units like the browser's */
  selectionStart: number;
  selectionEnd: number;
  selectionDirection: "forward" | "backward" | "none";
  /** A draft for a new conversation: its number, shown as "Draft #<number>", and when it was made */
  number?: number;
  created?: string;
  /** The files attached to a draft for a new conversation, in its folder (getDraftFilesDir). Only the backend
      changes these: what a browser sends is ignored */
  files?: DraftFile[];
  /** The title of a draft for a new conversation, shown instead of "Draft #<number>" and given to the conversation
      when it is sent. Only the backend sets it (`hooivork run --draft --title`): what a browser sends is ignored */
  name?: string;
}

export type { DraftFile };

/** At most this many files per draft, this large each and in total: Claude chooses what is copied into Hooivork's
    data folder, so it is kept to what makes sense to hand over (mockups, screenshots, notes) */
export const maxDraftFiles = 20;
export const maxDraftFileBytes = 10 * 1024 * 1024;
export const maxDraftFilesBytes = 25 * 1024 * 1024;

/** The drafts of a workspace, by conversation id, or for a new conversation by its draft id ("new-<hex>") */
export type Drafts = Record<string, Draft>;

/** A draft can't be larger than this */
export const maxDraftLength = 1_000_000;

/** A draft's title (`name`) can't be longer than this */
export const maxDraftNameLength = 200;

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

/** The pending writes per workspace, so they run one at a time */
const queues = new Map<string, Promise<unknown>>();

function enqueue<T>(workspaceId: string, work: () => Promise<T>): Promise<T> {
  const result = (queues.get(workspaceId) ?? Promise.resolve()).then(work, work);
  const settled = result.catch(() => undefined);
  queues.set(workspaceId, settled);
  void settled.then(() => {
    if (queues.get(workspaceId) === settled)
      queues.delete(workspaceId);
  });
  return result;
}

async function readDrafts(workspaceId: string): Promise<Drafts> {
  try {
    const parsed = JSON.parse(await readFile(getDraftsPath(workspaceId), "utf8")) as unknown;
    const drafts = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Drafts : {};
    if (Object.hasOwn(drafts, "")) { //the single draft for a new conversation of older versions
      if (!Object.hasOwn(drafts, legacyNewDraftId))
        drafts[legacyNewDraftId] = { ...drafts[""], number: freeNumber(drafts), created: new Date(0).toISOString() };
      delete drafts[""];
    }
    return drafts;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`Cannot read the drafts of workspace ${workspaceId}: ${(e as Error).message}`);
    return {};
  }
}

async function writeDrafts(workspaceId: string, drafts: Drafts) {
  const file = getDraftsPath(workspaceId);
  if (!Object.keys(drafts).length)
    return await rm(file, { force: true });
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(drafts, null, 2));
  await rename(tmp, file); //atomic replace, so a crash never leaves half a file
}

/** Check a draft from the browser, and clamp its selection to the text. A draft for a new conversation keeps the
    number, creation time and files it has (`stored`), or gets the number and time from the browser, or else gets
    new ones */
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
      created: newDraft.stored?.created ?? (typeof draft.created === "string" && !isNaN(Date.parse(draft.created)) ? new Date(draft.created).toISOString() : new Date().toISOString()),
      ...newDraft.stored?.files?.length && { files: newDraft.stored.files },
      ...newDraft.stored?.name && { name: newDraft.stored.name }
    }
  };
}

/** A name for `name` that isn't in `taken` yet: "mockup.png", then "mockup (2).png" */
function uniqueName(name: string, taken: Set<string>) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let unique = name;
  for (let n = 2; taken.has(unique.toLowerCase()); ++n) //case-insensitive, like the file system of a Mac
    unique = `${base} (${n})${ext}`;
  taken.add(unique.toLowerCase());
  return unique;
}

/** Check the files Claude wants to attach to a draft: absolute paths of regular files (a symlink counts as what it
    points to), within the limits. Returns them with the names they get in the draft's folder */
export async function checkAttachments(paths: string[]) {
  if (!Array.isArray(paths))
    throw new Error("attachments must be a list of paths");
  if (paths.length > maxDraftFiles)
    throw new Error(`At most ${maxDraftFiles} files can be attached`);
  const taken = new Set<string>();
  let total = 0;
  const checked: Array<{ source: string; name: string; size: number }> = [];
  for (const source of paths) {
    if (typeof source !== "string" || !path.isAbsolute(source))
      throw new Error(`Attach files by their absolute path, not '${String(source)}'`);
    const info = await stat(source).catch((e: NodeJS.ErrnoException) => {
      throw new Error(`Cannot attach '${source}': ${e.code === "ENOENT" ? "it doesn't exist" : e.message}`);
    });
    if (!info.isFile())
      throw new Error(`Cannot attach '${source}': only regular files can be attached, not folders or devices`);
    if (info.size > maxDraftFileBytes)
      throw new Error(`Cannot attach '${source}': it is larger than ${maxDraftFileBytes / 1024 / 1024} MB`);
    total += info.size;
    if (total > maxDraftFilesBytes)
      throw new Error(`The attached files are larger than ${maxDraftFilesBytes / 1024 / 1024} MB together`);
    checked.push({ source, name: uniqueName(path.basename(source), taken), size: info.size });
  }
  return checked;
}

/** Copy the checked files into the folder of a new draft. Nothing is left behind if one fails */
export async function copyAttachments(dir: string, files: Awaited<ReturnType<typeof checkAttachments>>): Promise<DraftFile[]> {
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (const file of files) {
      const target = path.join(dir, file.name);
      await copyFile(file.source, target);
      file.size = (await stat(target)).size; //it may have changed since it was checked
      if (file.size > maxDraftFileBytes)
        throw new Error(`Cannot attach '${file.source}': it is larger than ${maxDraftFileBytes / 1024 / 1024} MB`);
    }
    return files.map(({ name, size }) => ({ name, size }));
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}

/** Emits "changed" (the workspace id) when a draft for a new conversation appears or goes away, or the draft of a
    conversation gets text or loses it: they show in the statuses (see listWorkspaces and listConversations in api.ts). Emits "set" (workspace id, conversation or draft id, Draft) when a draft was
    written by something else than a browser (Claude's draft_new_conversation, a fork), so the browsers show it */
export const draftEvents = new EventEmitter;

/** How many drafts for new conversations the workspace has (their rows in the browser) */
export async function countNewConversationDrafts(workspaceId: string) {
  return newDrafts(await enqueue(workspaceId, () => readDrafts(workspaceId))).length;
}

/** Whether a conversation's draft has text: a message you started typing but haven't sent (its status is then Draft
    instead of Done, see listConversations in api.ts). Only whitespace doesn't count */
const hasText = (draft: Draft | undefined) => Boolean(draft?.text.trim());

/** What the workspace's drafts mean for its statuses: how many drafts for new conversations it has, and the ids of the
    conversations whose draft has text */
export async function getDraftSummary(workspaceId: string) {
  const drafts = await enqueue(workspaceId, () => readDrafts(workspaceId));
  return {
    newDrafts: newDrafts(drafts).length,
    withText: new Set(Object.entries(drafts).filter(([id, draft]) => !isValidNewDraftId(id) && hasText(draft)).map(([id]) => id))
  };
}

/** The drafts of the workspace, after the writes that are still pending (eg. the one a page sent while reloading) */
export async function getDrafts(workspaceId: string): Promise<Drafts> {
  getWorkspace(await readState(), workspaceId);
  return await enqueue(workspaceId, () => readDrafts(workspaceId));
}

/** Save the draft for a conversation of the workspace, or (a "new-<hex>" id) a draft for a new conversation. An empty text,
    or no draft, removes it. The workspace and conversation must exist: a save that arrives late doesn't bring back a draft
    for one that was removed */
export async function saveDraft(workspaceId: string, convId: string, draft: Draft | null) {
  const isNew = isValidNewDraftId(convId);
  if (!isNew && !isValidConversationId(convId))
    throw new Error(`Invalid conversation id '${convId}'`);
  if (draft && draft.text !== "")
    checkDraft(draft); //before waiting for the queue
  await enqueue(workspaceId, async () => {
    const state = await readState();
    if (isNew)
      getWorkspace(state, workspaceId);
    else
      getConversation(state, workspaceId, convId);
    const drafts = await readDrafts(workspaceId);
    const existed = Object.hasOwn(drafts, convId);
    const stored = existed ? drafts[convId] : undefined;
    const checked = draft && draft.text !== "" ? checkDraft(draft, isNew ? { drafts, stored } : undefined)
      : stored?.files?.length ? { ...stored, text: "", selectionStart: 0, selectionEnd: 0 } //a draft with files stays until it is discarded
      : null;
    if (checked)
      drafts[convId] = checked;
    else if (existed)
      delete drafts[convId];
    else
      return;
    await writeDrafts(workspaceId, drafts);
    if (isNew ? existed !== Boolean(checked) : hasText(stored) !== hasText(checked ?? undefined))
      draftEvents.emit("changed", workspaceId);
  });
}

/** Add a draft for a new conversation to the workspace, with the prompt and copies of the files at the absolute paths in
    `attachments`, for the user to look at and send. It gets the lowest free number. Never touches the drafts that
    are there already. `name`: its title (see Draft). Returns its id, number and files */
export async function addNewConversationDraft(workspaceId: string, text: string, attachments: string[] = [], name = "") {
  if (!text.trim())
    throw new Error("The prompt is empty");
  name = name.trim();
  if (name.length > maxDraftNameLength)
    throw new Error(`A draft's title can be at most ${maxDraftNameLength} characters`);
  checkDraft({ text, selectionStart: 0, selectionEnd: 0, selectionDirection: "none" });
  const toCopy = await checkAttachments(attachments);
  const id = newDraftId();
  const draft = await enqueue(workspaceId, async () => {
    getWorkspace(await readState(), workspaceId);
    const files = toCopy.length ? await copyAttachments(getDraftFilesDir(workspaceId, id), toCopy) : [];
    const drafts = await readDrafts(workspaceId);
    const added = checkDraft({ text, selectionStart: text.length, selectionEnd: text.length, selectionDirection: "none" }, { drafts, stored: undefined });
    if (files.length)
      added.files = files;
    if (name)
      added.name = name;
    drafts[id] = added;
    await writeDrafts(workspaceId, drafts);
    return added;
  });
  draftEvents.emit("changed", workspaceId);
  draftEvents.emit("set", workspaceId, id, draft);
  return { id, number: draft.number!, files: draft.files ?? [] };
}

/** Throw away a draft for a new conversation, with its files */
export async function discardDraft(workspaceId: string, draftId: string) {
  const dir = getDraftFilesDir(workspaceId, draftId); //also checks the ids
  const existed = await enqueue(workspaceId, async () => {
    const drafts = await readDrafts(workspaceId);
    const found = Object.hasOwn(drafts, draftId);
    if (found) {
      delete drafts[draftId];
      await writeDrafts(workspaceId, drafts);
    }
    await rm(dir, { recursive: true, force: true });
    return found;
  });
  if (existed)
    draftEvents.emit("changed", workspaceId);
}

/** Remove one file from a draft for a new conversation. A draft without text that loses its last file goes away */
export async function removeDraftFile(workspaceId: string, draftId: string, name: string) {
  const dir = getDraftFilesDir(workspaceId, draftId);
  const gone = await enqueue(workspaceId, async () => {
    const drafts = await readDrafts(workspaceId);
    const draft = Object.hasOwn(drafts, draftId) ? drafts[draftId] : undefined;
    if (!draft?.files?.some(file => file.name === name)) //only names it listed: never a path of the browser's
      throw new Error(`The draft has no file '${name}'`);
    await rm(path.join(dir, name), { force: true });
    draft.files = draft.files.filter(file => file.name !== name);
    if (!draft.files.length)
      delete draft.files;
    const empty = !draft.text && !draft.files;
    if (empty) {
      delete drafts[draftId];
      await rm(dir, { recursive: true, force: true });
    }
    await writeDrafts(workspaceId, drafts);
    return empty;
  });
  if (gone)
    draftEvents.emit("changed", workspaceId);
}

/** A draft for a new conversation is sent: remove it, and move its files to the conversation that starts
    (getConversationFilesDir). Returns the files with their new paths (none if the draft is gone or has no files), and
    the draft's title ("" if it has none) */
export async function takeDraft(workspaceId: string, draftId: string, convId: string): Promise<{ files: Array<DraftFile & { path: string }>; name: string }> {
  const from = getDraftFilesDir(workspaceId, draftId);
  const to = getConversationFilesDir(workspaceId, convId);
  const { existed, files, name } = await enqueue(workspaceId, async () => {
    const drafts = await readDrafts(workspaceId);
    const draft = Object.hasOwn(drafts, draftId) ? drafts[draftId] : undefined;
    if (draft) {
      delete drafts[draftId];
      await writeDrafts(workspaceId, drafts);
    }
    let files = draft?.files ?? [];
    if (files.length) {
      await mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
      await rename(from, to).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT")
          throw e;
        files = []; //someone removed the folder: nothing to hand over
      });
    } else
      await rm(from, { recursive: true, force: true });
    return { existed: Boolean(draft), files, name: draft?.name ?? "" };
  });
  if (existed)
    draftEvents.emit("changed", workspaceId);
  return { files: files.map(file => ({ ...file, path: path.join(to, file.name) })), name };
}

/** Put a text in the draft of a conversation of the workspace (eg. a fork's, see forkConversation in api.ts), with the cursor
    at its end, and show it in the browsers */
export async function setConversationDraft(workspaceId: string, convId: string, text: string) {
  const draft = checkDraft({ text, selectionStart: text.length, selectionEnd: text.length, selectionDirection: "none" });
  const hadText = await enqueue(workspaceId, async () => {
    getConversation(await readState(), workspaceId, convId);
    const drafts = await readDrafts(workspaceId);
    const had = hasText(drafts[convId]);
    drafts[convId] = draft;
    await writeDrafts(workspaceId, drafts);
    return had;
  });
  draftEvents.emit("set", workspaceId, convId, draft);
  if (hadText !== hasText(draft))
    draftEvents.emit("changed", workspaceId);
}

/** Remove the draft of a conversation that is removed from the workspace */
export async function removeDraft(workspaceId: string, convId: string) {
  await enqueue(workspaceId, async () => {
    const drafts = await readDrafts(workspaceId);
    if (!Object.hasOwn(drafts, convId))
      return;
    delete drafts[convId];
    await writeDrafts(workspaceId, drafts);
  });
}

/** Move the draft of a conversation along when it moves to another workspace */
export async function moveDraft(workspaceId: string, convId: string, targetWorkspaceId: string) {
  const draft = await enqueue(workspaceId, async () => {
    const drafts = await readDrafts(workspaceId);
    const moving = Object.hasOwn(drafts, convId) ? drafts[convId] : undefined;
    if (moving) {
      delete drafts[convId];
      await writeDrafts(workspaceId, drafts);
    }
    return moving;
  });
  if (draft) {
    await enqueue(targetWorkspaceId, async () => {
      const drafts = await readDrafts(targetWorkspaceId);
      drafts[convId] = draft;
      await writeDrafts(targetWorkspaceId, drafts);
    });
    if (hasText(draft))
      draftEvents.emit("changed", targetWorkspaceId);
  }
}

/** What goes along with the first message of a conversation started from a draft with files: a paragraph with their
    paths (appended to the prompt), and the images among them as images of the message, as far as Claude takes them
    (`imageCount`: the images the message has already) */
export async function describeHandedOverFiles(files: Array<DraftFile & { path: string }>, imageCount: number) {
  const images: PromptImage[] = [];
  for (const file of files) {
    if (imageCount + images.length >= maxPromptImages || file.size > maxImageBytes || !/\.(png|jpe?g|gif|webp)$/i.test(file.name))
      continue;
    const bytes = await readFile(file.path);
    const mimeType = sniffImageType(bytes);
    if (mimeType)
      images.push({ mimeType, data: bytes.toString("base64") });
  }
  const text = describeSentFiles(files.map(file => file.path), images.length > 0);
  return { text, images };
}
