/* The drafts in the message box: what you typed but haven't sent yet, with the selection (or cursor position) in it.
   Each conversation has its own. A workspace can also have any number of drafts for new conversations, each a row
   "Draft #<number>" in the conversation list (see newDraftRows). Switching to another conversation keeps the draft of
   the one you leave and shows the draft of the other.

   The backend keeps the text and selection (server/drafts.ts), so they survive a reload or a crash: a moment after
   you stop typing or moving the cursor, right away when you switch, and while the page goes away (closed, reloaded,
   or reloaded by Vite). Images and files attached to a draft are only kept while the page is open. See "Drafts" in doc/ui.md */

import { useCallback, useLayoutEffect, useMemo, useReducer, useRef, useSyncExternalStore } from "react";
import { api, callWhileLeaving } from "./api.ts";
import { socket } from "./socket.ts";
import type { DraftFile, ServerMessage } from "../shared/protocol.ts";
import type { Attachment } from "./components/PromptInput.tsx";

export interface Draft {
  text: string;
  selectionStart: number;
  selectionEnd: number;
  selectionDirection: "forward" | "backward" | "none";
  attachments: Attachment[];
  /** A draft for a new conversation: its number ("Draft #<number>") and when it was made */
  number?: number;
  created?: string;
  /** The files Claude attached to a draft for a new conversation, kept by the backend */
  files?: DraftFile[];
  /** The title of a draft for a new conversation, kept by the backend (see SavedDraft) */
  name?: string;
}

interface DraftKey {
  workspaceId: string;
  /** A conversation's id, or the id of a draft for a new conversation ("new-<hex>", see isNewDraftId) */
  convId: string;
}

/** A draft for a new conversation, as a row in the conversation list */
export interface NewDraftRow {
  workspaceId: string;
  /** Its id, "new-<hex>" */
  id: string;
  number: number;
  created: string;
  /** Its title, shown instead of "Draft #<number>". "" or missing: it has none */
  name?: string;
}

/** Whether the id is that of a draft for a new conversation (and not a conversation's) */
export const isNewDraftId = (id: string) => /^new-[0-9a-f]{12}$/.test(id);

const emptyDraft: Draft = { text: "", selectionStart: 0, selectionEnd: 0, selectionDirection: "none", attachments: [] };

/** How long after the last change a draft is saved */
const saveDelayMs = 750;
/** How long to wait before trying again when the backend couldn't be reached */
const retryDelayMs = 5000;

/** The state of this module, kept in Vite's data for it: when Vite replaces the module by a new version (the components
    using it accept the update, so this module isn't disposed), the new version goes on with the same drafts */
const shared = (import.meta.hot?.data ?? {}) as {
  drafts?: Map<string, Draft>;
  fetched?: Map<string, Promise<void>>;
  unsaved?: Map<string, DraftKey>;
  /** What the listeners for leaving the page call: the latest version of this module */
  onLeave?: () => void;
  onHide?: () => void;
  onMessage?: (msg: ServerMessage) => void;
  listening?: boolean;
  rerenders?: Set<() => void>;
  newRows?: Map<string, NewDraftRow>;
  rowListeners?: Set<() => void>;
};
/** The drafts known in this page, by "<workspace id>/<conversation id>". The latest version: unsaved changes included */
const drafts = shared.drafts ??= new Map<string, Draft>();
/** The workspaces whose drafts were fetched (or are being fetched) from the backend */
const fetched = shared.fetched ??= new Map<string, Promise<void>>();
/** The drafts that changed since they were last sent to the backend */
const unsaved = shared.unsaved ??= new Map<string, DraftKey>();
/** The useDraft hooks in the page, to show a draft that Claude wrote */
const rerenders = shared.rerenders ??= new Set<() => void>();
/** The drafts for new conversations, by key: those with a text (or images), and those you just added and are still
    empty. A row goes when its draft is sent or discarded, or when you leave it while it is empty (forgetEmptyDraft) */
const newRows = shared.newRows ??= new Map<string, NewDraftRow>();
/** The useNewDraftRows hooks, to show a row that was added or removed */
const rowListeners = shared.rowListeners ??= new Set<() => void>();
/** Changes whenever newRows does (useSyncExternalStore compares it) */
let rowsVersion = 0;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** Saves are sent one after the other, so an older version never overwrites a newer one */
let saving: Promise<void> = Promise.resolve();

function keyOf({ workspaceId, convId }: DraftKey) {
  return `${workspaceId}/${convId}`;
}

function rowsChanged() {
  ++rowsVersion;
  for (const listener of rowListeners)
    listener();
}

function setNewRow(row: NewDraftRow) {
  newRows.set(keyOf({ workspaceId: row.workspaceId, convId: row.id }), row);
  rowsChanged();
}

function deleteNewRow(key: string) {
  if (newRows.delete(key))
    rowsChanged();
}

/** The draft as the backend stores it: without the images, and null when there's no text */
function toSaved(key: string) {
  const draft = drafts.get(key);
  const row = newRows.get(key);
  return draft?.text ? {
    text: draft.text, selectionStart: draft.selectionStart, selectionEnd: draft.selectionEnd, selectionDirection: draft.selectionDirection,
    ...row && { number: row.number, created: row.created }
  } : null;
}

function scheduleSave(delayMs = saveDelayMs) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushDrafts, delayMs);
}

/** Send the changed drafts to the backend now */
export function flushDrafts() {
  clearTimeout(saveTimer);
  const changed = [...unsaved];
  unsaved.clear();
  for (const [key, which] of changed) {
    saving = saving.then(async () => {
      try {
        await api.saveDraft({ ...which, draft: toSaved(key) });
      } catch (e) {
        //Not reachable: try again later, unless it changed again meanwhile. Refused (eg. the conversation is gone): drop it
        if (e instanceof TypeError && !unsaved.has(key)) {
          unsaved.set(key, which);
          scheduleSave(retryDelayMs);
        }
      }
    });
  }
}

/** Resolves once the drafts sent to the backend so far are saved (or failed), eg. before it restarts */
export function whenDraftsSaved(): Promise<void> {
  return saving;
}

/** The page goes away: hand the changed drafts to the browser, which sends them after the page is gone */
function flushWhileLeaving() {
  clearTimeout(saveTimer);
  for (const [key, which] of unsaved)
    callWhileLeaving("saveDraft", { ...which, draft: toSaved(key) });
  unsaved.clear();
}

function changeDraft(which: DraftKey, change: Partial<Draft>) {
  const key = keyOf(which);
  if (isNewDraftId(which.convId) && !newRows.has(key)) //eg. one that was sent or discarded in another browser
    setNewRow({ workspaceId: which.workspaceId, id: which.convId, number: freeNumber(which.workspaceId), created: new Date().toISOString() });
  const draft = { ...drafts.get(key) ?? emptyDraft, ...change };
  if (!draft.text && !draft.attachments.length && !draft.files?.length)
    drafts.delete(key);
  else
    drafts.set(key, draft);
  if ("text" in change || "selectionStart" in change || "selectionEnd" in change || "selectionDirection" in change) {
    unsaved.set(key, which);
    scheduleSave();
  }
}

/** Fetch the drafts of a workspace from the backend, once. A draft changed in this page meanwhile is kept */
function fetchDrafts(workspaceId: string) {
  let fetching = fetched.get(workspaceId);
  if (!fetching) {
    fetching = api.getDrafts({ workspaceId }).then(saved => {
      for (const [convId, draft] of Object.entries(saved)) {
        const key = keyOf({ workspaceId, convId });
        if (!drafts.has(key) && !unsaved.has(key)) {
          drafts.set(key, { ...draft, attachments: [] });
          if (isNewDraftId(convId) && !newRows.has(key))
            addRowOf(workspaceId, convId, draft);
        }
      }
    }, () => {
      fetched.delete(workspaceId); //try again next time
    });
    fetched.set(workspaceId, fetching);
  }
  return fetching;
}

/** The row of a draft for a new conversation that the backend has. An empty row you added here that has the same
    number gets another one */
function addRowOf(workspaceId: string, id: string, draft: { number?: number; created?: string; name?: string }) {
  const number = draft.number ?? freeNumber(workspaceId);
  for (const [key, row] of newRows)
    if (row.workspaceId === workspaceId && row.number === number && !drafts.has(key)) {
      newRows.delete(key);
      setNewRow({ ...row, number: freeNumber(workspaceId, number) });
    }
  setNewRow({ workspaceId, id, number, created: draft.created ?? new Date().toISOString(), ...draft.name && { name: draft.name } });
}

/** Claude wrote a draft (see draft_new_conversation in server/tools.ts). Keep what you typed but haven't saved yet,
    and the images of the draft. A workspace whose drafts weren't fetched gets it when they are */
function showPushedDraft(msg: ServerMessage) {
  if (msg.type !== "draft" || !fetched.has(msg.workspaceId))
    return;
  const key = keyOf(msg);
  if (unsaved.has(key))
    return;
  drafts.set(key, { ...msg.draft, attachments: drafts.get(key)?.attachments ?? [] });
  if (isNewDraftId(msg.convId) && !newRows.has(key))
    addRowOf(msg.workspaceId, msg.convId, msg.draft);
  for (const rerender of rerenders)
    rerender();
}

/** The lowest number that no draft for a new conversation in the workspace has (besides `taken`) */
function freeNumber(workspaceId: string, taken?: number) {
  const used = new Set([...newRows.values()].filter(row => row.workspaceId === workspaceId).map(row => row.number));
  if (taken)
    used.add(taken);
  let number = 1;
  while (used.has(number))
    ++number;
  return number;
}

/** Add an empty draft for a new conversation to the workspace, with the lowest free number. Returns its id. Until
    you type in it, it only exists in this page */
export function addNewDraft(workspaceId: string) {
  const id = `new-${[...crypto.getRandomValues(new Uint8Array(6))].map(byte => byte.toString(16).padStart(2, "0")).join("")}`;
  setNewRow({ workspaceId, id, number: freeNumber(workspaceId), created: new Date().toISOString() });
  return id;
}

/** You left a draft for a new conversation: if it is empty (no text, no images), its row goes away */
export function forgetEmptyDraft(workspaceId: string, id: string) {
  const key = keyOf({ workspaceId, convId: id });
  if (isNewDraftId(id) && !drafts.has(key))
    deleteNewRow(key);
}

/** The drafts for new conversations in the workspaces whose drafts were fetched (and those you added here), by
    number. Rerenders when one is added or removed */
export function useNewDraftRows(): NewDraftRow[] {
  useSyncExternalStore(listener => {
    rowListeners.add(listener);
    return () => void rowListeners.delete(listener);
  }, () => rowsVersion);
  const version = rowsVersion;
  return useMemo(() => [...newRows.values()].sort((a, b) => a.number - b.number), [version]);
}

/** Make sure the drafts of the workspace are fetched, eg. to show its rows when all workspaces are listed */
export function loadDrafts(workspaceId: string) {
  void fetchDrafts(workspaceId);
}

shared.onLeave = flushWhileLeaving;
shared.onHide = flushDrafts;
shared.onMessage = showPushedDraft;
if (!shared.listening) {
  shared.listening = true;
  socket.subscribe(msg => shared.onMessage!(msg));
  window.addEventListener("pagehide", () => shared.onLeave!());
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && shared.onHide!());
  import.meta.hot?.on("vite:beforeFullReload", () => shared.onLeave!());
}

/** A conversation moved to another workspace: so does its draft (the backend moved the saved one already) */
export function moveDraft(convId: string, fromWorkspaceId: string, toWorkspaceId: string) {
  const from = keyOf({ workspaceId: fromWorkspaceId, convId });
  const draft = drafts.get(from);
  if (!draft)
    return;
  const to = { workspaceId: toWorkspaceId, convId };
  drafts.delete(from);
  unsaved.delete(from);
  drafts.set(keyOf(to), draft);
  unsaved.set(keyOf(to), to);
  scheduleSave();
}

/** Change a draft from outside its message box, eg. the first text typed while no conversation was selected, which
    goes into a new draft */
export function writeDraft(which: DraftKey, change: Partial<Draft>) {
  changeDraft(which, change);
  for (const rerender of rerenders)
    rerender();
}

/** Put a message back in a conversation's message box, eg. a queued message you cancelled: below what you typed
    there meanwhile (or above it: `place`), with its images added to the ones attached there */
export function restoreToDraft(which: DraftKey, text: string, attachments: Attachment[], place: "above" | "below" = "below") {
  const current = drafts.get(keyOf(which));
  const parts = place === "above" ? [text, current?.text ?? ""] : [current?.text ?? "", text];
  const combined = parts.every(part => part.trim()) ? `${parts[0].replace(/\s+$/, "")}\n\n${parts[1]}` : parts.find(part => part.trim()) ?? text;
  writeDraft(which, {
    text: combined,
    selectionStart: combined.length,
    selectionEnd: combined.length,
    selectionDirection: "none",
    attachments: [...current?.attachments ?? [], ...attachments]
  });
}

/** Throw away a draft from outside the message box, eg. when the row of a draft for a new conversation is discarded
    (with its files). Saved right away */
export function clearDraft(which: DraftKey) {
  const cleared = keyOf(which);
  drafts.delete(cleared);
  deleteNewRow(cleared);
  if (isNewDraftId(which.convId)) {
    unsaved.delete(cleared);
    flushDrafts();
    saving = saving.then(() => api.discardDraft({ workspaceId: which.workspaceId, draftId: which.convId }).catch(() => undefined));
  } else {
    unsaved.set(cleared, which);
    flushDrafts();
  }
  for (const rerender of rerenders)
    rerender();
}

/** Remove a file that Claude attached to a draft for a new conversation */
export async function removeDraftFile(which: DraftKey, name: string) {
  await api.removeDraftFile({ workspaceId: which.workspaceId, draftId: which.convId, name });
  const draft = drafts.get(keyOf(which));
  if (draft)
    changeDraft(which, { files: draft.files?.filter(file => file.name !== name) });
  for (const rerender of rerenders)
    rerender();
}

/** Whether there is a draft (text, images or files) for the conversation, as far as this page knows: a workspace's drafts
    are only known once it was selected */
export function hasDraft(workspaceId: string, convId: string) {
  return drafts.has(keyOf({ workspaceId, convId }));
}

/** The draft in the message box for the conversation (or a draft id: a new conversation in the workspace). Give
    `textareaRef` to the message box's textarea, and call `onChange` and `onSelect` from it: the draft records the
    selection and restores it when you come back to it */
export function useDraft(workspaceId: string, convId: string) {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /** Set the textarea's selection to the draft's after the next render */
  const restoreSelection = useRef(true);
  const restoreTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const key = keyOf({ workspaceId, convId });
  const draft = workspaceId ? drafts.get(key) ?? emptyDraft : emptyDraft;

  //Switched: save what you typed in the previous one right away, and show this one (once it's fetched)
  useLayoutEffect(() => {
    flushDrafts();
    restoreSelection.current = true;
    if (!workspaceId)
      return;
    let current = true;
    void fetchDrafts(workspaceId).then(() => {
      if (current) {
        restoreSelection.current = true;
        rerender();
      }
    });
    return () => {
      current = false;
    };
  }, [workspaceId, convId]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!restoreSelection.current || !textarea || textarea.value !== draft.text)
      return;
    restoreSelection.current = false;
    const restore = () => {
      if (textarea.value === draft.text)
        textarea.setSelectionRange(draft.selectionStart, draft.selectionEnd, draft.selectionDirection);
    };
    restore();
    /* Again once the event that switched is handled: clicking a list row moves the document's selection into the
       row afterwards, and Chrome then puts the textarea's selection back at the start */
    clearTimeout(restoreTimer.current);
    restoreTimer.current = setTimeout(restore);
  });
  useLayoutEffect(() => () => clearTimeout(restoreTimer.current), []);

  //A draft that Claude wrote shows right away, with the cursor at its end if it is this one
  useLayoutEffect(() => {
    const pushed = () => {
      restoreSelection.current = true;
      rerender();
    };
    rerenders.add(pushed);
    return () => void rerenders.delete(pushed);
  }, []);

  /** Record the text and selection as they are in the textarea now */
  const record = useCallback((text: string) => {
    if (!workspaceId)
      return;
    const textarea = textareaRef.current;
    const selection = textarea && textarea.value === text
      ? { selectionStart: textarea.selectionStart, selectionEnd: textarea.selectionEnd, selectionDirection: textarea.selectionDirection }
      : { selectionStart: text.length, selectionEnd: text.length, selectionDirection: "none" as const };
    changeDraft({ workspaceId, convId }, { text, ...selection });
    rerender();
  }, [workspaceId, convId]);

  /** The text was typed in the textarea */
  const onChange = record;

  /** The selection or cursor moved in the textarea */
  const onSelect = useCallback(() => {
    const textarea = textareaRef.current;
    const current = drafts.get(key) ?? emptyDraft;
    if (textarea && textarea.value === current.text && (textarea.selectionStart !== current.selectionStart || textarea.selectionEnd !== current.selectionEnd || textarea.selectionDirection !== current.selectionDirection))
      record(textarea.value);
  }, [key, record]);

  /** Replace the text, with the cursor at its end */
  const setText = useCallback((text: string) => {
    if (!workspaceId)
      return;
    changeDraft({ workspaceId, convId }, { text, selectionStart: text.length, selectionEnd: text.length, selectionDirection: "none" });
    restoreSelection.current = true;
    rerender();
  }, [workspaceId, convId]);

  /** Change the attached images and files. Those that were still being read when you switched go to the draft they were added to */
  const setAttachments = useCallback((update: (attachments: Attachment[]) => Attachment[]) => {
    if (!workspaceId)
      return;
    changeDraft({ workspaceId, convId }, { attachments: update(drafts.get(keyOf({ workspaceId, convId }))?.attachments ?? []) });
    rerender();
  }, [workspaceId, convId]);

  /** Throw away a draft (this one or another), eg. once it was sent. Saved right away */
  const clear = useCallback((which: DraftKey) => {
    const cleared = keyOf(which);
    drafts.delete(cleared);
    deleteNewRow(cleared);
    unsaved.set(cleared, which);
    flushDrafts();
    if (cleared === key)
      restoreSelection.current = true;
    rerender();
  }, [key]);

  return { ...draft, textareaRef, onChange, onSelect, setText, setAttachments, clear };
}
