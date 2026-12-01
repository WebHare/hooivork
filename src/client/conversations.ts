/* What the views of conversations share: the rows of the conversation list (including the (New) rows), fetching
   them, keeping up with the backend's changes, and telling it what you look at. Used by App.tsx, which shows all
   workspaces, and by views that show a single workspace. */

import { useCallback, useEffect, useState } from "react";
import { api, type ConversationRow, type TaskDetails, type TaskRow } from "./api.ts";
import { closeNotification } from "./notifications.ts";
import { socket } from "./socket.ts";

/** A conversation in the list, with the workspace it belongs to (the list can show those of all workspaces) */
export type ConversationItem = ConversationRow & { taskId: string; workspace: string };

/** The drag type of a conversation that can move to another workspace. Its data: `{ taskId, convId }` as JSON */
export const conversationDragType = "application/x-hooivork-conversation";

/** The key of a workspace's (New) row in the conversation list: the conversation you're writing the first message
    for. It isn't a conversation yet, its message is the workspace's draft for a new conversation (see drafts.ts) */
const newRowPrefix = "*new*/";
export const newRowId = (taskId: string) => newRowPrefix + taskId;
export const isNewRow = (c: { id: string }) => c.id.startsWith(newRowPrefix);
/** The workspace of a row's id, if it is a (New) row */
export const newRowTaskId = (id: string) => id.startsWith(newRowPrefix) ? id.slice(newRowPrefix.length) : undefined;

/** The (New) row of a workspace */
export function makeNewRow(task: Pick<TaskRow, "id" | "title">, startedAt: string): ConversationItem {
  return {
    id: newRowId(task.id), taskId: task.id, workspace: task.title, name: "(New)", type: "claude", status: "draft", statusLabel: "Draft", statusDetail: "",
    cwd: "", started: startedAt, lastMessage: startedAt, canStop: false, canMove: false, canDismiss: false, canSend: true, archived: "",
    canArchive: false, nameFromClaude: true, permissionMode: "", model: "", unread: false
  };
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

/** The current time, updated every 30 seconds, for the ages in the conversation list */
export function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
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

/** The conversations of a workspace (newest first) and its details, fetched again when `refreshKey` changes. With
    `allOf`, the conversations of all those workspaces instead (taskId then only selects the details). `reset`
    empties both right away, eg. when switching to another workspace */
export function useConversations({ taskId, allOf, refreshKey, run }: { taskId: string; allOf?: TaskRow[]; refreshKey: unknown; run: Run }) {
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [taskDetails, setTaskDetails] = useState<TaskDetails | null>(null);

  useEffect(() => {
    let stopped = false;
    if (!taskId && !allOf) {
      setConversations([]);
      setTaskDetails(null);
      return;
    }
    const listOf = async (id: string, workspace: string) =>
      (await api.listConversations({ taskId: id })).map(c => ({ ...c, taskId: id, workspace }));
    void run(async () => {
      try {
        const [list, details] = await Promise.all([
          allOf
            ? Promise.all(allOf.map(t => listOf(t.id, t.title).catch(() => []))).then(lists => lists.flat()) //one may just have been deleted
            : listOf(taskId, ""),
          taskId ? api.getTask({ taskId }) : null
        ]);
        if (stopped)
          return;
        setConversations(list.sort((a, b) => b.started.localeCompare(a.started)));
        setTaskDetails(details);
      } catch (e) {
        if (stopped)
          return;
        setConversations([]);
        setTaskDetails(null);
        if (!(e as Error).message.startsWith("No such workspace")) //it was deleted
          throw e;
      }
    });
    return () => {
      stopped = true;
    };
  }, [taskId, allOf, refreshKey, run]);

  const reset = useCallback(() => {
    setConversations([]);
    setTaskDetails(null);
  }, []);

  return { conversations, taskDetails, reset };
}
