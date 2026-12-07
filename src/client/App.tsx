/* The Hooivork UI: the workspaces (tasks in the code), the conversations of the selected workspace and the selected
   conversation (a chat or a terminal). The lists are fetched through the API, and fetched again when the backend says
   something changed. The parts that a view of a single workspace shares with it are in conversations.ts,
   ConversationList, ConversationPane and TodoPane. The URL's hash follows the selection, and the selection the hash
   (see "Links to conversations" in doc/ui.md) */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type FolderRow, type TaskRow } from "./api.ts";
import { ConversationDialog } from "./components/ConversationDialog.tsx";
import { ConversationList } from "./components/ConversationList.tsx";
import { ConversationPane } from "./components/ConversationPane.tsx";
import { Grid, type GridColumn } from "./components/Grid.tsx";
import { Layout } from "./components/Layout.tsx";
import { MoveConversationDialog } from "./components/MoveConversationDialog.tsx";
import { SettingsDialog } from "./components/SettingsDialog.tsx";
import { WelcomePane } from "./components/WelcomePane.tsx";
import { RestartRequestDialog } from "./components/RestartRequestDialog.tsx";
import { McpDialog } from "./components/McpDialog.tsx";
import { TaskDialog, type NewTaskPrefill } from "./components/TaskDialog.tsx";
import { TodoPane } from "./components/TodoPane.tsx";
import { UpdateIndicator } from "./components/UpdateIndicator.tsx";
import { askConfirm } from "./confirm.ts";
import { copyConversationLink, requestChatAnchor } from "./links.ts";
import { listenForNotifications } from "./notifications.ts";
import { showWaitingCount } from "./attentionbadge.ts";
import { addNewDraft, clearDraft, forgetEmptyDraft, hasDraft, isNewDraftId, loadDrafts, moveDraft, useNewDraftRows } from "./drafts.ts";
import { conversationDragType, makeNewRow, useBackendChanges, useConversations, useErrorBar, useReportView, type ConversationItem } from "./conversations.ts";
import { usePlugins } from "./plugins.ts";
import { readStored, readStoredJSON, storeJSON, useStoredState } from "./storedstate.ts";
import { conversationHash, conversationIdOfDraft, parseConversationHash, type ConversationLink } from "../shared/links.ts";
import { getSelectedFolder, rememberSelectedFolder, type SelectedFolder } from "./selectedfolders.ts";
import { getChangesRefreshKey, noChangeKeys, reportChangeKey, type ChangeKeys } from "./changeskey.ts";
import { useStableCallback } from "./stablecallback.ts";

/** The pulldown's value for "All workspaces" */
const allWorkspaces = "*all*";

const taskRowKey = (t: TaskRow) => t.id;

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

/** The conversation to select when switching to a workspace: the one selected there before. A draft for a new
    conversation only if it still has a text, otherwise it went away when you left it */
function rememberedConversation(taskId: string): string {
  const id = readSelectedConversations()[taskId] ?? "";
  return isNewDraftId(id) && !hasDraft(taskId, id) ? "" : id;
}

/** The hash for a selection. A draft for a new conversation has the id of the conversation it becomes (see
    shared/links.ts), so sending it leaves the hash as it is */
function selectionHash(taskId: string, convId: string) {
  return taskId ? conversationHash({ taskId, convId: isNewDraftId(convId) ? conversationIdOfDraft(convId) : convId }) : "";
}

/** Put a hash in the address bar without a new history entry (and without a hashchange event) */
function replaceHash(hash: string) {
  history.replaceState(history.state, "", location.pathname + location.search + hash);
}

export function App() {
  /** The workspace and conversation in the URL the page was opened with: they're selected instead of the
      remembered ones, once the backend confirms they exist (see followLink) */
  const [startLink] = useState(() => parseConversationHash(location.hash));
  /** "1": the workspaces column is collapsed, a pulldown above the conversations selects the workspace instead */
  const [workspacesCollapsed, setWorkspacesCollapsed] = useStoredState("workspacesCollapsed", "");
  /** "all": with the workspaces column collapsed, list the conversations of all workspaces */
  const [conversationScope, setConversationScope] = useStoredState("conversationScope", "");
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  /** The list of workspaces was fetched: without any, the welcome page shows */
  const [tasksLoaded, setTasksLoaded] = useState(false);
  const [taskId, setTaskId] = useStoredState("task", "", startLink?.taskId);
  const [convId, setConvId] = useState(() => startLink ? startLink.convId : taskId ? rememberedConversation(taskId) : "");
  /** The folder and changed file selected in the workspace (remembered per workspace, see selectedfolders.ts) */
  const [folderSel, setFolderSel] = useState<SelectedFolder>(() => taskId ? getSelectedFolder(taskId) : { folder: "", commit: "", file: "" });
  /** What the chat reported about its turn: the changes of the selected folder are fetched again when it changes */
  const [changeKeys, setChangeKeys] = useState<ChangeKeys>(noChangeKeys);
  /** The folders of the selected workspace, with the workspace they were fetched for: until they are, none are shown */
  const [folderRows, setFolderRows] = useState<{ taskId: string; rows: FolderRow[] }>({ taskId: "", rows: [] });
  /** "1": the git changes above a Claude conversation are hidden (see the toolbar's Changes button) */
  const [changesHidden, setChangesHidden] = useStoredState("changesHidden", "");
  /** "1": the conversation list also shows the archived conversations and terminals */
  const [showArchived, setShowArchived] = useStoredState("conversations.showArchived", "");
  const { connected, refresh } = useBackendChanges();
  const { error, clearError, run } = useErrorBar();
  const [dialog, setDialog] = useState<"" | "task" | "newTask" | "conversationSettings" | "moveConversation" | "settings">("");
  /** What the New workspace dialog is filled in with, and the page the Settings dialog opens on (the welcome page's
      links) */
  const [newTaskPrefill, setNewTaskPrefill] = useState<NewTaskPrefill>();
  const [settingsPage, setSettingsPage] = useState<string>();
  /** The items the enabled plugins add to a workspace's context menu */
  const workspaceActions = usePlugins().flatMap(p => p.workspaceActions);
  /** The drafts for new conversations (of the workspaces whose drafts were fetched), see drafts.ts */
  const newDraftRows = useNewDraftRows();
  /** Increased to put the focus in the message box */
  const [focusRequest, setFocusRequest] = useState(0);

  const task = tasks.find(t => t.id === taskId);
  const collapsed = workspacesCollapsed === "1";
  /** List the conversations of all workspaces. Selecting one also selects its workspace */
  const showAll = collapsed && conversationScope === "all";
  /* All workspaces: the conversations are fetched again whenever the list of workspaces is, which happens on every
     change (so a change doesn't fetch them twice) */
  const { conversations, taskDetails, reset: resetConversations } = useConversations({ taskId, allOf: showAll ? tasks : undefined, refreshKey: showAll ? null : refresh, run });
  /** The conversations in the list: archived ones only when you asked for them, or when one is selected (opened
      through a link) */
  const shownConversations = useMemo(() => showArchived ? conversations : conversations.filter(c => !c.archived || c.id === convId), [conversations, showArchived, convId]);
  const archivedCount = conversations.length - conversations.filter(c => !c.archived).length;
  const conversation = shownConversations.find(c => c.id === convId);
  const conversationId = conversation?.id ?? "";
  const onChangeKey = useCallback((key: string) => setChangeKeys(state => reportChangeKey(state, conversationId, key)), [conversationId]);
  /** The selected draft for a new conversation, "" if none */
  const draftId = isNewDraftId(convId) ? convId : "";

  useReportView(convId);

  //Remember the selection per workspace. taskId and convId change together (React batches the updates)
  useEffect(() => {
    if (taskId)
      rememberSelectedConversation(taskId, convId);
  }, [taskId, convId]);

  /* The hash follows the selection. Selecting another conversation, or another workspace, adds a history entry, so
     Back goes back to the one before. Only filling in the hash is no new entry: when the page is opened without
     one, when a conversation is selected in a workspace where none was, and when no workspace is selected
     anymore */
  useEffect(() => {
    const hash = selectionHash(taskId, convId);
    if (location.hash === hash)
      return; //nothing changed, or the selection came from the hash
    const current = parseConversationHash(location.hash);
    if (!hash || !current || current.taskId === taskId && !current.convId)
      replaceHash(hash);
    else
      history.pushState(null, "", location.pathname + location.search + hash);
  }, [taskId, convId]);

  //The browser tab's title and favicon show how many conversations wait for you (see attentionbadge.ts)
  useEffect(() => {
    void showWaitingCount(tasks.reduce((sum, t) => sum + t.waiting, 0));
  }, [tasks]);

  useEffect(() => {
    let stopped = false;
    void run(async () => {
      const list = await api.listTasks();
      if (!stopped) {
        setTasks(list.sort((a, b) => b.updated.localeCompare(a.updated)));
        setTasksLoaded(true);
      }
    });
    return () => {
      stopped = true;
    };
  }, [refresh, run]);

  /** The folders of the selected workspace and the worktrees of the selected conversation, fetched again whenever the
      backend's state changes (eg. Claude lists a worktree) */
  useEffect(() => {
    let stopped = false;
    if (!taskId)
      return;
    void run(async () => {
      try {
        const rows = await api.listFolders({ taskId, convId: convId && !isNewDraftId(convId) ? convId : undefined });
        if (!stopped)
          setFolderRows({ taskId, rows });
      } catch (e) {
        if (!(e as Error).message.startsWith("No such workspace")) //it was deleted
          throw e;
      }
    });
    return () => {
      stopped = true;
    };
  }, [taskId, convId, refresh, run]);
  const shownFolders = folderRows.taskId === taskId ? folderRows.rows : null;
  //The folder selected in the workspace, or the primary one when the remembered one isn't there (any more)
  useEffect(() => {
    if (shownFolders?.length && !shownFolders.some(f => f.id === folderSel.folder))
      setFolderSel({ folder: shownFolders[0].id, commit: "", file: "" });
  }, [shownFolders, folderSel.folder]);
  useEffect(() => {
    if (taskId)
      rememberSelectedFolder(taskId, folderSel);
  }, [taskId, folderSel]);

  //With all workspaces listed, show the drafts for new conversations of each of them
  useEffect(() => {
    if (showAll)
      for (const t of tasks)
        loadDrafts(t.id);
  }, [showAll, tasks]);

  /** Leaving the selected draft for a new conversation: it goes away if it is empty */
  function leaveNewRow() {
    if (draftId)
      forgetEmptyDraft(taskId, draftId);
  }

  function selectTask(id: string) {
    if (id !== taskId) {
      leaveNewRow();
      resetConversations();
      setConvId(id ? rememberedConversation(id) : "");
      setFolderSel(id ? getSelectedFolder(id) : { folder: "", commit: "", file: "" });
      setTaskId(id);
    }
  }

  /** Select a conversation in the list. With all workspaces listed, that also selects its workspace */
  function selectConversation(id: string) {
    if (id === convId)
      return;
    leaveNewRow();
    const rowTaskId = newDraftRows.find(row => row.id === id)?.taskId ?? conversations.find(c => c.id === id)?.taskId;
    if (rowTaskId && rowTaskId !== taskId)
      setTaskId(rowTaskId);
    setConvId(id);
  }

  /** Select what a link leads to: a workspace and, unless convId is "", one of its conversations */
  function selectLink(target: ConversationLink) {
    if (target.taskId !== taskId) {
      leaveNewRow();
      resetConversations();
    } else if (target.convId !== convId)
      leaveNewRow();
    setTaskId(target.taskId); //also when it's the one the page was opened with, which isn't stored yet
    setConvId(target.convId);
  }

  /** The current selection and selectLink, for what runs after an await or in an event listener */
  const latest = useRef({ taskId, convId, selectLink });
  latest.current = { taskId, convId, selectLink };
  /** The hash of the link being followed, "" if none */
  const following = useRef("");

  /** Follow a link to a workspace or conversation (the URL the page was opened with, a changed hash, a link in the
      chat): select what the backend finds for it. A conversation that moved is found in its new workspace. If it
      leads nowhere (an unknown workspace), `fallback` is selected; if it leads elsewhere, the hash is corrected. The
      error bar tells what wasn't found */
  const followLink = (link: ConversationLink, fallback: ConversationLink) => run(async () => {
    const hash = conversationHash(link);
    following.current = hash;
    try {
      const found = await api.resolveConversationLink({ taskId: link.taskId, convId: link.convId });
      if (following.current !== hash)
        return; //another link is followed since
      const target = found.taskId ? found : fallback;
      replaceHash(selectionHash(target.taskId, target.convId));
      latest.current.selectLink(target);
      if (link.anchor && found.convId === link.convId) //the hash loses the spot: the chat is told about it instead
        requestChatAnchor(found.convId, link.anchor);
      if (found.problem)
        throw new Error(found.problem);
    } finally {
      if (following.current === hash)
        following.current = "";
    }
  });
  const followLinkRef = useRef(followLink);
  followLinkRef.current = followLink;

  //The URL the page was opened with, and changes of the hash: the address bar, Back and Forward, a link in the chat
  useEffect(() => {
    if (startLink) {
      const storedTaskId = readStored("task") ?? "";
      void followLinkRef.current(startLink, { taskId: storedTaskId, convId: storedTaskId ? rememberedConversation(storedTaskId) : "" });
    }
    function onNavigate() {
      const link = parseConversationHash(location.hash);
      const { taskId: currentTaskId, convId: currentConvId } = latest.current;
      if (!link || location.hash === selectionHash(currentTaskId, currentConvId) || location.hash === following.current)
        return;
      void followLinkRef.current(link, { taskId: currentTaskId, convId: currentConvId });
    }
    window.addEventListener("hashchange", onNavigate);
    window.addEventListener("popstate", onNavigate);
    return () => {
      window.removeEventListener("hashchange", onNavigate);
      window.removeEventListener("popstate", onNavigate);
    };
  }, [startLink]);

  /** Add a draft for a new conversation to the workspace, select it and put the focus in the message box. Returns
      its id */
  function newConversation(id: string) {
    if (id !== taskId)
      selectTask(id);
    else
      leaveNewRow();
    const newDraftId = addNewDraft(id);
    setConvId(newDraftId);
    setFocusRequest(n => n + 1);
    return newDraftId;
  }

  /** Remove a draft for a new conversation, and the message you started in it */
  const discardNewRow = async (row: ConversationItem) => {
    if (hasDraft(row.taskId, row.id) && !await askConfirm(`Discard ${row.name}, the message you started for a new conversation?`, "Discard"))
      return;
    clearDraft({ taskId: row.taskId, convId: row.id });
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
    if (task && await askConfirm(`Delete workspace '${task.title}'?\n\nRunning Claude turns and shells are stopped, and the logs of its terminals and conversations are deleted. Claude's own transcripts are kept. Its folders themselves are not touched.`, "Delete")) {
      await api.deleteTask({ taskId: task.id });
      selectTask("");
      rememberSelectedConversation(task.id, "");
    }
  });

  const newTerminal = () => run(async () => setConvId(await api.startTerminal({ taskId })));

  const removeConversation = (conversation: ConversationItem) => run(async () => {
    const consequence = conversation.type === "terminal" ? "Its shell is stopped and its log is deleted." : "Its log is deleted. Claude's own transcript of it is kept.";
    if (await askConfirm(`Remove '${conversation.name}' from this workspace?\n\n${consequence}`, "Remove")) {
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
    { key: "title", name: "Workspace", width: 260, render: t => t.title, title: t => t.title, sortValue: t => t.title, cellClass: t => t.unread ? "unread" : undefined },
    {
      key: "status", name: "Status", width: 140, sortValue: t => t.statusLabel, cellClass: t => `status status--${t.status}`,
      title: t => t.statusDetail ? `${t.statusLabel}: ${t.statusDetail}` : t.statusLabel,
      render: t => <>{t.statusLabel}{t.statusDetail && <span className="status__detail">: {t.statusDetail}</span>}</>
    },
    {
      key: "todos", name: "Todos", width: 70, align: "end", sortValue: t => t.todos - t.todosDone,
      title: t => t.todos ? `${t.todos - t.todosDone} of ${t.todos} todo items still to do` : undefined,
      render: t => t.todos - t.todosDone || ""
    }
  ], []);

  /* The lists render again only when their props change (memo), and selecting a conversation shouldn't change those
     of the workspaces list and the todo list. So their callbacks are stable (useStableCallback) */
  const onTaskSelect = useStableCallback(selectTask);
  const onTaskOpen = useStableCallback(() => setDialog("task"));
  const taskEmptyMenu = useStableCallback(() => [{ label: "New workspace", action: () => {
    setNewTaskPrefill(undefined);
    setDialog("newTask");
  } }]);
  const onTaskDrop = useStableCallback((t: TaskRow, data: string) => {
    const from = JSON.parse(data) as { taskId: string; convId: string };
    if (from.taskId !== t.id)
      void moveConversation(from, t.id);
  });
  const taskDrop = useMemo(() => ({ type: conversationDragType, onDrop: onTaskDrop }), [onTaskDrop]);
  const taskMenu = useStableCallback((t: TaskRow) => [
    { label: "New conversation", action: () => newConversation(t.id) },
    { label: "New terminal", action: () => void run(async () => setConvId(await api.startTerminal({ taskId: t.id }))) },
    { label: "Open in Terminal", action: () => void run(() => api.openTaskInTerminal({ taskId: t.id })) },
    ...workspaceActions.length ? ["separator" as const] : [],
    ...workspaceActions.map(a => ({ label: a.title, action: () => void run(() => api.runWorkspaceAction({ taskId: t.id, actionId: a.id })) })),
    "separator" as const,
    { label: "Copy link", action: () => copyConversationLink({ taskId: t.id, convId: "" }) },
    { label: "Properties…", action: () => setDialog("task") },
    "separator" as const,
    { label: "Delete…", action: () => void deleteTask(t) }
  ]);

  const tasksPanel = (
    <div className="pane">
      <div className="pane__bar pane__header">
        <strong>Workspaces</strong>
        <button className="pane__collapse" title="Collapse the workspaces column" onClick={() => setWorkspacesCollapsed("1")}>«</button>
      </div>
      <div className="list">
        <Grid id="tasks" columns={taskColumns} rows={tasks} rowKey={taskRowKey} selected={taskId} onSelect={onTaskSelect}
          onOpen={onTaskOpen} emptyMenu={taskEmptyMenu} empty="No workspaces yet. Add one with New workspace."
          drop={taskDrop} menu={taskMenu} />
      </div>
    </div>
  );

  /** The drafts for new conversations, at the top of the list: the selected workspace's, or with all workspaces
      listed every one's */
  const startedAt = useMemo(() => new Date().toISOString(), []);
  const listRows = useMemo(() => {
    const newRowItems = newDraftRows.flatMap(row => {
      const t = tasks.find(t => t.id === row.taskId);
      return t && (showAll || t.id === taskId) ? [makeNewRow(t, row, startedAt)] : [];
    });
    return newRowItems.length ? [...newRowItems, ...shownConversations] : shownConversations;
  }, [newDraftRows, tasks, showAll, taskId, startedAt, shownConversations]);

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
  /** The selected folder, if it is a git checkout: its changed files and the diff of the selected one show above a
      Claude conversation */
  const changesFolder = shownFolders?.find(f => f.id === folderSel.folder)?.checkout ? folderSel.folder : "";
  const changesRefreshKey = getChangesRefreshKey(changeKeys, conversationId);

  const onConversationSelect = useStableCallback(selectConversation);
  const onShowArchivedChange = useStableCallback((show: boolean) => setShowArchived(show ? "1" : ""));
  const onOpenNewRow = useStableCallback((c: ConversationItem) => {
    setConvId(c.id);
    setFocusRequest(n => n + 1);
  });
  const onDiscardNewRow = useStableCallback(discardNewRow);
  const onConversationSettings = useStableCallback(() => setDialog("conversationSettings"));
  const onNewConversation = useStableCallback(() => newConversation(taskId));
  const onMoveConversation = useStableCallback(() => setDialog("moveConversation"));
  const onArchiveConversation = useStableCallback((c: ConversationItem) => void archiveConversation(c));
  const onUnarchiveConversation = useStableCallback((c: ConversationItem) => void unarchiveConversation(c));
  const onRemoveConversation = useStableCallback((c: ConversationItem) => void removeConversation(c));
  //The changes above the chat (memo too): selecting a folder, an entry of its commit list or a changed file
  const onFolderSelect = useStableCallback((id: string) => setFolderSel({ folder: id, commit: "", file: "" }));
  const onCommitSelect = useStableCallback((commit: string) => setFolderSel(sel => ({ ...sel, commit, file: "" })));
  const onFileChange = useStableCallback((file: string) => setFolderSel(sel => ({ ...sel, file })));

  const conversationsAndTodos = (
    <Layout key="conversations" id="columns-conversations-todos" orientation="vertical" sizes={[60, 40]}>{[
      <ConversationList key="conversations" rows={listRows} selected={convId} onSelect={onConversationSelect} showWorkspace={showAll}
        header={workspaceSelect} hint={taskDetails ? taskDetails.workFolderError || taskDetails.workFolderPath : showAll ? "Select a conversation" : "Select a workspace"}
        archivedCount={archivedCount} showArchived={Boolean(showArchived)} onShowArchivedChange={onShowArchivedChange}
        onOpenNewRow={onOpenNewRow} onDiscardNewRow={onDiscardNewRow} onSettings={onConversationSettings}
        onNew={task ? onNewConversation : undefined}
        onMove={tasks.length >= 2 ? onMoveConversation : undefined}
        onArchive={onArchiveConversation} onUnarchive={onUnarchiveConversation} onRemove={onRemoveConversation} run={run} />,
      <TodoPane key="todos" taskId={taskId} refresh={refresh} run={run} />
    ]}</Layout>
  );

  const chatPanel = tasksLoaded && !tasks.length ? (
    <WelcomePane
      onOpenPlugins={() => {
        setSettingsPage("plugins");
        setDialog("settings");
      }}
      onNewWorkspace={prefill => {
        setNewTaskPrefill(prefill);
        setDialog("newTask");
      }} />
  ) : (
    <ConversationPane taskId={taskId} hasWorkspace={Boolean(task)} conversation={conversation} draftId={draftId} focusRequest={focusRequest} changesShown={!changesHidden}
      onNewConversation={() => newConversation(taskId)}
      onStarted={setConvId}
      onForked={newConvId => {
        setConvId(newConvId);
        setFocusRequest(n => n + 1);
      }}
      onArchive={c => void archiveConversation(c)} onUnarchive={c => void unarchiveConversation(c)}
      folders={shownFolders} selectedFolder={folderSel.folder} onFolderSelect={onFolderSelect}
      diffFolder={changesFolder} selectedCommit={folderSel.commit} onCommitSelect={onCommitSelect} selectedFile={folderSel.file} onFileChange={onFileChange} changesRefreshKey={changesRefreshKey} onChangeKey={onChangeKey} run={run} />
  );

  return (
    <div className="app">
      <header className="toolbar">
        <strong className="toolbar__title">Hooivork</strong>
        <button onClick={() => {
          setNewTaskPrefill(undefined);
          setDialog("newTask");
        }}>New workspace</button>
        <button disabled={!task} onClick={() => newConversation(taskId)}>New conversation</button>
        <button disabled={!task} onClick={() => void newTerminal()}>New terminal</button>
        <button disabled={!task} onClick={() => void run(() => api.openTaskInTerminal({ taskId }))}>Open in Terminal</button>
        {workspaceActions.filter(a => a.toolbar).map(a => <button key={a.id} disabled={!task} onClick={() => void run(() => api.runWorkspaceAction({ taskId, actionId: a.id }))}>{a.title}</button>)}
        <button disabled={!task} onClick={() => setDialog("task")}>Properties</button>
        <button disabled={!task} onClick={() => void deleteTask(task)}>Delete</button>
        <span className="toolbar__spacer" />
        <UpdateIndicator />
        <button aria-pressed={!changesHidden} onClick={() => setChangesHidden(changesHidden ? "" : "1")}
          title="Show the git commits, changed files and diff above a Claude conversation">Changes</button>
        {!connected && <span className="toolbar__offline">Disconnected, reconnecting…</span>}
        <button onClick={() => {
          setSettingsPage(undefined);
          setDialog("settings");
        }}>Settings</button>
      </header>
      {error && <div className="error error--bar" onClick={clearError}>{error}</div>}

      {collapsed
        ? <Layout key="collapsed" id="columns-collapsed" orientation="horizontal" sizes={[30, 70]}>{[conversationsAndTodos, chatPanel]}</Layout>
        : <Layout key="columns" id="columns" orientation="horizontal" sizes={[30, 20, 50]}>{[tasksPanel, conversationsAndTodos, chatPanel]}</Layout>}

      {dialog === "task" && taskId && <TaskDialog taskId={taskId} onClose={() => setDialog("")} />}
      {dialog === "newTask" && <TaskDialog taskId="" prefill={newTaskPrefill} onClose={() => setDialog("")} onAdded={selectTask} />}
      {dialog === "settings" && <SettingsDialog initialPage={settingsPage} onClose={() => setDialog("")} />}
      <RestartRequestDialog />
      <McpDialog />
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
