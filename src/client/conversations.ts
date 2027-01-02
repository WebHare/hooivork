/* What the views of conversations share: the rows of the conversation list (including the drafts for new
   conversations), fetching
   them, keeping up with the backend's changes, and telling it what you look at. Used by App.tsx, which shows all
   workspaces, and by views that show a single workspace. */

import { useCallback, useEffect, useState } from "react";
import { api, type ConversationRow, type WorkspaceDetails, type WorkspaceRow } from "./api.ts";
import { isNewDraftId, type NewDraftRow } from "./drafts.ts";
import { askConfirm } from "./confirm.ts";
import { closeNotification } from "./notifications.ts";
import { reuseRows } from "./reuserows.ts";
import { socket } from "./socket.ts";

/** A conversation in the list, with the workspace it belongs to (the list can show those of all workspaces) */
export type ConversationItem = ConversationRow & { workspaceId: string; workspaceTitle: string };

/** The drag type of a conversation that can move to another workspace. Its data: `{ workspaceId, convId }` as JSON */
export const conversationDragType = "application/x-hooivork-conversation";

/** Whether a row in the conversation list is a draft for a new conversation: the conversation you're writing the
    first message for. It isn't a conversation yet; its key is the draft's id (see drafts.ts) */
export const isNewRow = (c: { id: string }) => isNewDraftId(c.id);

/** The row of a draft for a new conversation. `startedAt`: when the list was shown, so drafts sort above the
    conversations by age */
export function makeNewRow(workspace: Pick<WorkspaceRow, "id" | "title">, draft: NewDraftRow, startedAt: string): ConversationItem {
  return {
    id: draft.id, workspaceId: workspace.id, workspaceTitle: workspace.title, name: draft.name || `Draft #${draft.number}`, status: "draft", statusLabel: "Draft", statusDetail: "",
    cwd: "", started: startedAt, lastMessage: startedAt, canStop: false, canMove: false, canDismiss: false, canSend: true, question: "", archived: "", workspaceArchived: false,
    canArchive: false, nameFromClaude: true, permissionMode: "", model: "", account: null, unread: false, blockers: [], leftForUser: [], ordered: false
  };
}

/** "1 step" or "3 steps" */
export function countSteps(count: number) {
  return count === 1 ? "1 step" : `${count} steps`;
}

/** The steps Claude left for you in a conversation that you haven't done or ignored (see "Left for you" in
    doc/conversations.md) */
export function openLeftForUser(c: Pick<ConversationItem, "leftForUser">) {
  return c.leftForUser.filter(item => !item.outcome);
}

/** Before a conversation is archived: if steps are still left for you in it, ask whether to archive it anyway, as
    they are out of sight then. Resolves with whether to go on */
export async function confirmArchive(c: ConversationItem): Promise<boolean> {
  const open = openLeftForUser(c);
  if (!open.length)
    return true;
  return await askConfirm(`Archive '${c.name}' with ${countSteps(open.length)} still left for you?\n\n${open.map(item => `• ${item.text}`).join("\n")}\n\nOpen steps stay on its list, but you won't see them while it is archived.`, "Archive");
}

export function formatDate(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** How long ago `iso` was, in a few characters: "now", "5m", "2h", "3d" */
export function formatAge(iso: string, now: number) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1)
    return "now";
  if (minutes < 60)
    return `${minutes}m`;
  if (minutes < 24 * 60)
    return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

/** How long ago `iso` was, kept up to date. A component of its own: only the ages that change are drawn again, not the
    rows of the list */
export function Age({ iso }: { iso: string }) {
  const [age, setAge] = useState(() => formatAge(iso, Date.now()));
  useEffect(() => {
    const update = () => setAge(formatAge(iso, Date.now()));
    update();
    const timer = setInterval(update, 30_000);
    return () => clearInterval(timer);
  }, [iso]);
  return age;
}

/** The error bar: `run` runs something that talks to the backend, and shows its error if it fails */
export function useErrorBar() {
  const [error, setError] = useState("");
  const run = useCallback(async (action: () => Promise<unknown>) => {
    try {
      setError("");
      await action();
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  return { error, clearError: () => setError(""), run };
}

export type Run = ReturnType<typeof useErrorBar>["run"];

/** Whether we're connected to the backend, and `refresh`: increased whenever the lists must be fetched again (the
    backend says something changed, or we reconnected and may have missed changes) */
export function useBackendChanges() {
  const [connected, setConnected] = useState(socket.connected);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const unsubscribe = socket.subscribe(msg => {
      if (msg.type === "changed" || msg.type === "plugins") //plugins describe the workspaces' folders
        setRefresh(r => r + 1);
    });
    const unlisten = socket.onConnection(isConnected => {
      setConnected(isConnected);
      if (isConnected)
        setRefresh(r => r + 1);
    });
    //It may have connected between the first render and this effect: the listener missed that
    if (socket.connected && !connected) {
      setConnected(true);
      setRefresh(r => r + 1);
    }
    return () => {
      unsubscribe();
      unlisten();
    };
  }, []);
  return { connected, refresh };
}

/** Tell the backend which conversation you're looking at, and whether this page is visible: that marks it read (see
    server/unread.ts) */
export function useReportView(convId: string) {
  useEffect(() => {
    const view = () => {
      const visible = document.visibilityState === "visible";
      socket.send({ type: "view", convId: convId || null, visible });
      if (visible && convId)
        closeNotification(convId);
    };
    const unlisten = socket.onConnection(isConnected => isConnected && view());
    document.addEventListener("visibilitychange", view);
    view();
    return () => {
      unlisten();
      document.removeEventListener("visibilitychange", view);
    };
  }, [convId]);
}

/** The items of a list in the new order you dragged them into, right away (before the backend has it): `ids` are the
    ones the list showed, in their new order. The ones it didn't show keep their places, as in order.ts on the backend */
export function applyOrder<T extends { id: string }>(items: T[], ids: string[]): T[] {
  const byId = new Map(items.map(item => [item.id, item]));
  const moved = [...new Set(ids)].map(id => byId.get(id)).filter(item => item !== undefined);
  const movedSet = new Set(moved);
  let next = 0;
  return items.map(item => movedSet.has(item) ? moved[next++] : item);
}

/** The conversations of a workspace (in the order of its list: newest first, unless you put them in an order of your
    own) and its details, fetched again when `refreshKey` changes. With `allOf`, the conversations of all those
    workspaces instead, newest first (workspaceId then only selects the details). `reset` empties both right away, eg.
    when switching to another workspace. `reorder` puts the workspace's conversations in the order you dragged them
    into, `resetOrder` back in their own order */
export function useConversations({ workspaceId, allOf, refreshKey, run }: { workspaceId: string; allOf?: WorkspaceRow[]; refreshKey: unknown; run: Run }) {
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [workspaceDetails, setWorkspaceDetails] = useState<WorkspaceDetails | null>(null);

  /** The workspaces whose conversations are listed, as a string: a new `allOf` with the same workspaces (eg. one was
      updated) doesn't fetch them again, and with all workspaces listed, selecting another one doesn't either */
  const listed = JSON.stringify(allOf ? allOf.map(t => [t.id, t.title]) : workspaceId ? [[workspaceId, ""]] : []);
  const isAll = Boolean(allOf);
  useEffect(() => {
    let stopped = false;
    const titles = new Map(JSON.parse(listed) as Array<[string, string]>);
    if (!titles.size) {
      setConversations([]);
      return;
    }
    void run(async () => {
      try {
        //One that was just deleted is left out
        const lists = await api.listConversationsOf({ workspaceIds: [...titles.keys()] });
        if (stopped)
          return;
        const list = lists.flatMap(({ workspaceId: id, conversations: rows }) => rows.map(c => ({ ...c, workspaceId: id, workspaceTitle: titles.get(id) ?? "" })));
        if (isAll)
          list.sort((a, b) => b.started.localeCompare(a.started));
        setConversations(current => reuseRows(current, list));
      } catch (e) {
        if (stopped)
          return;
        setConversations([]);
        throw e;
      }
    });
    return () => {
      stopped = true;
    };
  }, [listed, isAll, refreshKey, run]);

  useEffect(() => {
    let stopped = false;
    if (!workspaceId) {
      setWorkspaceDetails(null);
      return;
    }
    void run(async () => {
      try {
        const details = await api.getWorkspace({ workspaceId });
        if (!stopped)
          setWorkspaceDetails(details);
      } catch (e) {
        if (stopped)
          return;
        setWorkspaceDetails(null);
        if (!(e as Error).message.startsWith("No such workspace")) //it was deleted
          throw e;
      }
    });
    return () => {
      stopped = true;
    };
  }, [workspaceId, refreshKey, run]);

  const reset = useCallback(() => {
    if (!isAll) //otherwise the list stays the same
      setConversations([]);
    setWorkspaceDetails(null);
  }, [isAll]);

  const reorder = useCallback((ids: string[]) => {
    setConversations(current => applyOrder(current, ids));
    void run(() => api.setConversationOrder({ workspaceId, ids }));
  }, [workspaceId, run]);

  const resetOrder = useCallback(() => void run(() => api.setConversationOrder({ workspaceId, ids: null })), [workspaceId, run]);

  return { conversations, workspaceDetails, reset, reorder, resetOrder };
}
