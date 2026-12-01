/* The Hooivork UI: the workspaces (tasks in the code), the conversations of the selected workspace and the selected
   conversation (a chat or a terminal). The lists are fetched through the API, and fetched again when the backend says
   something changed. The parts that a view of a single workspace shares with it are in conversations.ts,
   ConversationList, ConversationPane and TodoPane */

import { useEffect, useMemo, useRef, useState } from "react";
import { api, type TaskRow } from "./api.ts";
import { ConversationDialog } from "./components/ConversationDialog.tsx";
import { ConversationList } from "./components/ConversationList.tsx";
import { ConversationPane } from "./components/ConversationPane.tsx";
import { Grid, type GridColumn } from "./components/Grid.tsx";
import { Layout } from "./components/Layout.tsx";
import { MoveConversationDialog } from "./components/MoveConversationDialog.tsx";
import { SettingsDialog } from "./components/SettingsDialog.tsx";
import { TaskDialog } from "./components/TaskDialog.tsx";
import { TodoPane } from "./components/TodoPane.tsx";
import { listenForNotifications } from "./notifications.ts";
import { showWaitingCount } from "./attentionbadge.ts";
import { clearDraft, hasDraft, moveDraft } from "./drafts.ts";
import { conversationDragType, formatDate, makeNewRow, newRowId, newRowTaskId, useBackendChanges, useConversations, useErrorBar, useReportView, type ConversationItem } from "./conversations.ts";
import { usePlugins } from "./plugins.ts";
import { readStoredJSON, storeJSON, useStoredState } from "./storedstate.ts";

/** The pulldown's value for "All workspaces" */
const allWorkspaces = "*all*";

/** The conversation last selected in each workspace (task id → conversation id), remembered in the browser so
    switching back to a workspace selects it again */
function readSelectedConversations(): Record<string, string> {
  const stored = readStoredJSON("selectedConversations");
  return stored && typeof stored === "object" ? stored as Record<string, string> : {};
}

function rememberSelectedConversation(taskId: string, convId: string) {
  const selected = readSelectedConversations();
  if (convId)
    selected[taskId] = convId;
  else
    delete selected[taskId];
  storeJSON("selectedConversations", selected);
}

/** The conversation to select when switching to a workspace: the one selected there before. A (New) row only if it
    still holds a draft, otherwise it went away when you left it */
function rememberedConversation(taskId: string): string {
  const id = readSelectedConversations()[taskId] ?? "";
  return id === newRowId(taskId) && !hasDraft(taskId, "") ? "" : id;
}

export function App() {
  /** "1": the workspaces column is collapsed, a pulldown above the conversations selects the workspace instead */
  const [workspacesCollapsed, setWorkspacesCollapsed] = useStoredState("workspacesCollapsed", "");
  /** "all": with the workspaces column collapsed, list the conversations of all workspaces */
  const [conversationScope, setConversationScope] = useStoredState("conversationScope", "");
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [taskId, setTaskId] = useStoredState("task", "");
  const [convId, setConvId] = useState(() => taskId ? rememberedConversation(taskId) : "");
  /** "1": the conversation list also shows the archived conversations and terminals */
  const [showArchived, setShowArchived] = useStoredState("conversations.showArchived", "");
  const { connected, refresh } = useBackendChanges();
  const { error, clearError, run } = useErrorBar();
  const [dialog, setDialog] = useState<"" | "task" | "newTask" | "conversationSettings" | "moveConversation" | "settings">("");
  /** The items the enabled plugins add to a workspace's context menu */
  const workspaceActions = usePlugins().flatMap(p => p.workspaceActions);
  /** The workspaces with a (New) row you added (New conversation, or typing with no conversation selected). A
      workspace with a draft for a new conversation has one too */
  const [newRows, setNewRows] = useState<string[]>([]);
  /** Increased to put the focus in the message box */
  const [focusRequest, setFocusRequest] = useState(0);

  const task = tasks.find(t => t.id === taskId);
  const collapsed = workspacesCollapsed === "1";
  /** List the conversations of all workspaces. Selecting one also selects its workspace */
  const showAll = collapsed && conversationScope === "all";
  /* All workspaces: the conversations are fetched again whenever the list of workspaces is, which happens on every
     change (so a change doesn't fetch them twice) */
  const { conversations, taskDetails, reset: resetConversations } = useConversations({ taskId, allOf: showAll ? tasks : undefined, refreshKey: showAll ? null : refresh, run });
  /** The conversations in the list: archived ones only when you asked for them */
  const shownConversations = useMemo(() => showArchived ? conversations : conversations.filter(c => !c.archived), [conversations, showArchived]);
  const archivedCount = conversations.length - conversations.filter(c => !c.archived).length;
  const conversation = shownConversations.find(c => c.id === convId);
  const newRowSelected = convId === newRowId(taskId);

  useReportView(convId);

  //Remember the selection per workspace. taskId and convId change together (React batches the updates)
  useEffect(() => {
    if (taskId)
      rememberSelectedConversation(taskId, convId);
  }, [taskId, convId]);

  //The browser tab's title and favicon show how many conversations wait for you (see attentionbadge.ts)
  useEffect(() => {
    void showWaitingCount(tasks.reduce((sum, t) => sum + t.waiting, 0));
  }, [tasks]);

  useEffect(() => {
    let stopped = false;
    void run(async () => {
      const list = await api.listTasks();
      if (!stopped)
        setTasks(list.sort((a, b) => b.updated.localeCompare(a.updated)));
    });
    return () => {
      stopped = true;
    };
  }, [refresh, run]);

  /** Leaving the selected (New) row: it goes away, unless it holds a draft */
  function leaveNewRow() {
    if (newRowSelected)
      setNewRows(rows => rows.filter(t => t !== taskId));
  }

  function selectTask(id: string) {
    if (id !== taskId) {
      leaveNewRow();
      resetConversations();
      setConvId(id ? rememberedConversation(id) : "");
      setTaskId(id);
    }
  }

  /** Select a conversation in the list. With all workspaces listed, that also selects its workspace */
  function selectConversation(id: string) {
    if (id === convId)
      return;
    leaveNewRow();
    const rowTaskId = newRowTaskId(id) ?? conversations.find(c => c.id === id)?.taskId;
    if (rowTaskId && rowTaskId !== taskId)
      setTaskId(rowTaskId);
    setConvId(id);
  }

  /** Add a (New) row for the workspace (if it hasn't one yet), select it and put the focus in the message box */
  function newConversation(id: string) {
    if (id !== taskId)
      selectTask(id);
    setNewRows(rows => rows.includes(id) ? rows : [...rows, id]);
    setConvId(newRowId(id));
    setFocusRequest(n => n + 1);
  }

  /** Remove a (New) row, and the message you started in it */
  const discardNewRow = (row: ConversationItem) => {
    if (hasDraft(row.taskId, "") && !confirm("Discard the message you started for this new conversation?"))
      return;
    clearDraft({ taskId: row.taskId, convId: "" });
    setNewRows(rows => rows.filter(t => t !== row.taskId));
    if (convId === row.id)
      setConvId("");
  };

  //Clicking a desktop notification selects its conversation (see notifications.ts)
  const selectTaskRef = useRef(selectTask);
  selectTaskRef.current = selectTask;
  useEffect(() => listenForNotifications((notifiedTaskId, notifiedConvId) => {
    selectTaskRef.current(notifiedTaskId);
    setConvId(notifiedConvId);
  }), []);

  const deleteTask = (task: TaskRow | undefined) => run(async () => {
    if (task && confirm(`Delete workspace '${task.title}'?\n\nRunning Claude turns and shells are stopped, and the logs of its terminals and conversations are deleted. Claude's own transcripts are kept. Its folders themselves are not touched.`)) {
      await api.deleteTask({ taskId: task.id });
      selectTask("");
      rememberSelectedConversation(task.id, "");
    }
  });

  const newTerminal = () => run(async () => setConvId(await api.startTerminal({ taskId })));

  const removeConversation = (conversation: ConversationItem) => run(async () => {
    const consequence = conversation.type === "terminal" ? "Its shell is stopped and its log is deleted." : "Its log is deleted. Claude's own transcript of it is kept.";
    if (confirm(`Remove '${conversation.name}' from this workspace?\n\n${consequence}`)) {
      await api.removeConversation({ taskId: conversation.taskId, convId: conversation.id });
      setConvId("");
    }
  });

  /** Archive a conversation or terminal. If archived ones aren't shown it disappears from the list, and so does the
      selection */
  const archiveConversation = (c: ConversationItem) => run(async () => {
    await api.archiveConversation({ taskId: c.taskId, convId: c.id });
    if (!showArchived && c.id === convId)
      setConvId("");
  });

  const unarchiveConversation = (c: ConversationItem) => run(() => api.unarchiveConversation({ taskId: c.taskId, convId: c.id }));

  /** Move a conversation to another workspace, and select it there */
  const moveConversation = (from: { taskId: string; convId: string }, targetTaskId: string) => run(async () => {
    if (from.taskId === targetTaskId)
      return;
    await api.moveConversation({ ...from, targetTaskId });
    moveDraft(from.convId, from.taskId, targetTaskId);
    selectTask(targetTaskId);
    setConvId(from.convId);
  });

  const taskColumns = useMemo((): GridColumn<TaskRow>[] => [
    { key: "title", name: "Workspace", width: 260, render: t => t.title, sortValue: t => t.title, cellClass: t => t.unread ? "unread" : undefined },
    { key: "status", name: "Status", width: 140, render: t => t.statusLabel, sortValue: t => t.statusLabel, cellClass: t => `status status--${t.status}` },
    {
      key: "todos", name: "Todos", width: 70, align: "end", sortValue: t => t.todos - t.todosDone, cellClass: t => t.todos && t.todosDone === t.todos ? "todos--done" : undefined,
      title: t => t.todos ? `${t.todosDone} of ${t.todos} todo items done` : undefined,
      render: t => t.todos ? `${t.todosDone}/${t.todos}` : ""
    },
    { key: "updated", name: "Last update", width: 150, render: t => formatDate(t.updated), sortValue: t => t.updated }
  ], []);

  const tasksPanel = (
    <div className="pane">
      <div className="pane__bar pane__header">
        <strong>Workspaces</strong>
        <button className="pane__collapse" title="Collapse the workspaces column" onClick={() => setWorkspacesCollapsed("1")}>«</button>
      </div>
      <div className="list">
        <Grid id="tasks" columns={taskColumns} rows={tasks} rowKey={t => t.id} defaultSort={{ column: "updated", direction: "descending" }} selected={taskId} onSelect={selectTask}
          onOpen={() => setDialog("task")} empty="No workspaces yet. Add one with New workspace."
          drop={{
            type: conversationDragType,
            onDrop: (t, data) => {
              const from = JSON.parse(data) as { taskId: string; convId: string };
              if (from.taskId !== t.id)
                void moveConversation(from, t.id);
            }
          }}
          menu={t => [
            { label: "New conversation", action: () => newConversation(t.id) },
            { label: "New terminal", action: () => void run(async () => setConvId(await api.startTerminal({ taskId: t.id }))) },
            ...workspaceActions.length ? ["separator" as const] : [],
            ...workspaceActions.map(a => ({ label: a.title, action: () => void run(() => api.runWorkspaceAction({ taskId: t.id, actionId: a.id })) })),
            "separator",
            { label: "Properties…", action: () => setDialog("task") },
            "separator",
            { label: "Delete…", action: () => void deleteTask(t) }
          ]} />
      </div>
    </div>
  );

  /** The (New) rows, at the top of the list: the selected workspace's, or with all workspaces listed every one's */
  const startedAt = useMemo(() => new Date().toISOString(), []);
  const newRowItems = tasks
    .filter(t => (showAll || t.id === taskId) && (newRows.includes(t.id) || hasDraft(t.id, "")))
    .map(t => makeNewRow(t, startedAt));
  const listRows = newRowItems.length ? [...newRowItems, ...shownConversations] : shownConversations;

  const workspaceSelect = collapsed && <div className="pane__bar pane__header">
    <select className="pane__select" aria-label="Workspace" value={showAll ? allWorkspaces : taskId} onChange={e => {
      setConversationScope(e.target.value === allWorkspaces ? "all" : "");
      if (e.target.value !== allWorkspaces)
        selectTask(e.target.value);
    }}>
      {!showAll && !task && <option value="">Select a workspace</option>}
      <option value={allWorkspaces}>All workspaces</option>
      {tasks.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
    </select>
    <button className="pane__collapse" title="Show the workspaces column" onClick={() => setWorkspacesCollapsed("")}>»</button>
  </div>;

  //The conversations, with the workspace's todo list below them
  const conversationsAndTodos = (
    <Layout key="conversations" id="columns-conversations" orientation="vertical" sizes={[50, 50]}>{[
      <ConversationList key="conversations" rows={listRows} selected={convId} onSelect={selectConversation} showWorkspace={showAll}
        header={workspaceSelect} hint={taskDetails ? taskDetails.workFolderError || taskDetails.workFolderPath : showAll ? "Select a conversation" : "Select a workspace"}
        archivedCount={archivedCount} showArchived={Boolean(showArchived)} onShowArchivedChange={show => setShowArchived(show ? "1" : "")}
        onOpenNewRow={c => {
          setConvId(c.id);
          setFocusRequest(n => n + 1);
        }}
        onDiscardNewRow={discardNewRow} onSettings={() => setDialog("conversationSettings")}
        onMove={tasks.length >= 2 ? () => setDialog("moveConversation") : undefined}
        onArchive={c => void archiveConversation(c)} onUnarchive={c => void unarchiveConversation(c)} onRemove={c => void removeConversation(c)} run={run} />,
      <TodoPane key="todos" taskId={taskId} refresh={refresh} run={run} />
    ]}</Layout>
  );

  const chatPanel = (
    <ConversationPane taskId={taskId} hasWorkspace={Boolean(task)} conversation={conversation} newRowSelected={newRowSelected} focusRequest={focusRequest}
      onNewConversation={() => newConversation(taskId)}
      onStarted={newConvId => {
        setNewRows(rows => rows.filter(t => t !== taskId));
        setConvId(newConvId);
      }}
      onForked={newConvId => {
        setConvId(newConvId);
        setFocusRequest(n => n + 1);
      }}
      onUnarchive={c => void unarchiveConversation(c)} run={run} />
  );

  return (
    <div className="app">
      <header className="toolbar">
        <strong className="toolbar__title">Hooivork</strong>
        <button onClick={() => setDialog("newTask")}>New workspace</button>
        <button disabled={!task} onClick={() => newConversation(taskId)}>New conversation</button>
        <button disabled={!task} onClick={() => void newTerminal()}>New terminal</button>
        <button disabled={!task} onClick={() => setDialog("task")}>Properties</button>
        <button disabled={!task} onClick={() => void deleteTask(task)}>Delete</button>
        <span className="toolbar__spacer" />
        {!connected && <span className="toolbar__offline">Disconnected, reconnecting…</span>}
        <button onClick={() => setDialog("settings")}>Settings</button>
      </header>
      {error && <div className="error error--bar" onClick={clearError}>{error}</div>}

      {collapsed
        ? <Layout key="collapsed" id="columns-collapsed" orientation="horizontal" sizes={[30, 70]}>{[conversationsAndTodos, chatPanel]}</Layout>
        : <Layout key="columns" id="columns" orientation="horizontal" sizes={[30, 20, 50]}>{[tasksPanel, conversationsAndTodos, chatPanel]}</Layout>}

      {dialog === "task" && taskId && <TaskDialog taskId={taskId} onClose={() => setDialog("")} />}
      {dialog === "newTask" && <TaskDialog taskId="" onClose={() => setDialog("")} onAdded={selectTask} />}
      {dialog === "settings" && <SettingsDialog onClose={() => setDialog("")} />}
      {dialog === "conversationSettings" && conversation && <ConversationDialog key={conversation.id} taskId={taskId} conversation={conversation} onClose={() => setDialog("")} />}
      {dialog === "moveConversation" && conversation && <MoveConversationDialog conversation={conversation} tasks={tasks} onClose={() => setDialog("")}
        onMoved={targetTaskId => {
          moveDraft(conversation.id, conversation.taskId, targetTaskId);
          selectTask(targetTaskId);
          setConvId(conversation.id);
        }} />}
    </div>
  );
}
