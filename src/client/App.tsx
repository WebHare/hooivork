/* The Hooivork UI: the workspaces (tasks in the code), the conversations of the selected workspace and the selected
   conversation (a chat or a terminal). The lists are fetched through the API, and fetched again when the backend says something changed. */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { api, type ConversationRow, type TaskDetails, type TaskRow } from "./api.ts";
import { ChatPane } from "./components/ChatPane.tsx";
import { ConversationDialog, ModelSelect, PermissionModeSelect, validDefaults, type NewConversationDefaults } from "./components/ConversationDialog.tsx";
import { Grid, type GridColumn } from "./components/Grid.tsx";
import { MoveConversationDialog } from "./components/MoveConversationDialog.tsx";
import { PromptInput, toPromptImages } from "./components/PromptInput.tsx";
import { describeSendKey, isSendKey, SettingsDialog } from "./components/SettingsDialog.tsx";
import { TaskDialog } from "./components/TaskDialog.tsx";
import { TerminalPane } from "./components/TerminalPane.tsx";
import { UsageMeter } from "./components/UsageMeter.tsx";
import { TodoPane } from "./components/TodoPane.tsx";
import { closeNotification, listenForNotifications } from "./notifications.ts";
import { showWaitingCount } from "./attentionbadge.ts";
import { hasDraft, moveDraft, useDraft } from "./drafts.ts";
import { useSettings } from "./settings.ts";
import { socket } from "./socket.ts";
import { useStoredState } from "./storedstate.ts";

/** A conversation in the list, with the workspace it belongs to (the list can show those of all workspaces) */
type ConversationItem = ConversationRow & { taskId: string; workspace: string };

/** The drag type of a conversation that can move to another workspace. Its data: `{ taskId, convId }` as JSON */
const conversationDragType = "application/x-hooivork-conversation";

/** The key of a workspace's (New) row in the conversation list: the conversation you're writing the first message
    for. It isn't a conversation yet, its message is the workspace's draft for a new conversation (see drafts.ts) */
const newRowPrefix = "*new*/";
const newRowId = (taskId: string) => newRowPrefix + taskId;
const isNewRow = (c: { id: string }) => c.id.startsWith(newRowPrefix);

/** The pulldown's value for "All workspaces" */
const allWorkspaces = "*all*";

function formatDate(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** How long ago `iso` was, in a few characters: "now", "5m", "2h", "3d" */
function formatAge(iso: string, now: number) {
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
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function App() {
  /** "1": the workspaces column is collapsed, a pulldown above the conversations selects the workspace instead */
  const [workspacesCollapsed, setWorkspacesCollapsed] = useStoredState("workspacesCollapsed", "");
  /** "all": with the workspaces column collapsed, list the conversations of all workspaces */
  const [conversationScope, setConversationScope] = useStoredState("conversationScope", "");
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [taskId, setTaskId] = useStoredState("task", "");
  const [taskDetails, setTaskDetails] = useState<TaskDetails | null>(null);
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [convId, setConvId] = useState("");
  /** "1": the conversation list also shows the archived conversations and terminals */
  const [showArchived, setShowArchived] = useStoredState("conversations.showArchived", "");
  const now = useNow();
  const [connected, setConnected] = useState(socket.connected);
  const [error, setError] = useState("");
  const [suggestion, setSuggestion] = useState("");
  const [dialog, setDialog] = useState<"" | "task" | "newTask" | "conversationSettings" | "moveConversation" | "settings">("");
  const settings = useSettings();
  /** The items the plugins add to a workspace's context menu. Plugins are loaded when the backend starts, so
      they're fetched again when the connection comes back */
  const [workspaceActions, setWorkspaceActions] = useState<Array<{ id: string; title: string }>>([]);
  useEffect(() => {
    if (connected)
      api.getWorkspaceActions().then(setWorkspaceActions, () => { });
  }, [connected]);
  /** The permission mode and model for new conversations: the ones you last started a conversation with, or chose in
      the footer below the message box while no conversation was selected */
  const [storedPermissionMode, setStoredPermissionMode] = useStoredState("newConversation.permissionMode", "");
  const [storedModel, setStoredModel] = useStoredState("newConversation.model", "");
  const newConversationDefaults = validDefaults({ permissionMode: storedPermissionMode, model: storedModel });
  const setNewConversationDefaults = ({ permissionMode, model }: NewConversationDefaults) => {
    setStoredPermissionMode(permissionMode);
    setStoredModel(model);
  };
  /** The workspaces with a (New) row you added (New conversation, or typing with no conversation selected). A
      workspace with a draft for a new conversation has one too */
  const [newRows, setNewRows] = useState<string[]>([]);
  /** Give the message box the focus after the next render */
  const focusPrompt = useRef(false);
  /** Increased to fetch the lists again */
  const [refresh, setRefresh] = useState(0);

  const task = tasks.find(t => t.id === taskId);
  const collapsed = workspacesCollapsed === "1";
  /** List the conversations of all workspaces. Selecting one also selects its workspace */
  const showAll = collapsed && conversationScope === "all";
  /** The conversations in the list: archived ones only when you asked for them */
  const shownConversations = useMemo(() => showArchived ? conversations : conversations.filter(c => !c.archived), [conversations, showArchived]);
  const archivedCount = conversations.length - conversations.filter(c => !c.archived).length;
  const conversation = shownConversations.find(c => c.id === convId);
  const newRowSelected = convId === newRowId(taskId);
  /** What you typed in the message box, with the images pasted or dropped into it: each conversation has its own,
      and so has the workspace for a new conversation (see drafts.ts) */
  const draft = useDraft(taskId, conversation?.id ?? "");
  const { text: message, attachments } = draft;

  useEffect(() => {
    if (!focusPrompt.current)
      return;
    focusPrompt.current = false;
    //Also after the event that got here is handled: a closing context menu gives the focus back to its list
    const focus = () => draft.textareaRef.current?.focus();
    focus();
    setTimeout(focus);
  });

  /** Run something that talks to the backend, showing its error if it fails */
  const run = useCallback(async (action: () => Promise<unknown>) => {
    try {
      setError("");
      await action();
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  /* Tell the backend which conversation you're looking at, and whether this tab is visible: that marks it read (see
     server/unread.ts) */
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

  //The browser tab's title and favicon show how many conversations wait for you (see attentionbadge.ts)
  useEffect(() => {
    void showWaitingCount(tasks.reduce((sum, t) => sum + t.waiting, 0));
  }, [tasks]);

  useEffect(() => {
    const unsubscribe = socket.subscribe(msg => {
      if (msg.type === "changed")
        setRefresh(r => r + 1);
    });
    const unlisten = socket.onConnection(isConnected => {
      setConnected(isConnected);
      if (isConnected)
        setRefresh(r => r + 1); //we may have missed changes
    });
    return () => {
      unsubscribe();
      unlisten();
    };
  }, []);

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

  /* What makes the conversations be fetched again. All workspaces: the list of workspaces, which is fetched again
     on every change (so a change doesn't fetch them twice) */
  const conversationsKey = showAll ? tasks : refresh;
  useEffect(() => {
    let stopped = false;
    if (!taskId && !showAll) {
      setConversations([]);
      setTaskDetails(null);
      return;
    }
    const listOf = async (id: string, workspace: string) =>
      (await api.listConversations({ taskId: id })).map(c => ({ ...c, taskId: id, workspace }));
    void run(async () => {
      try {
        const [list, details] = await Promise.all([
          showAll
            ? Promise.all(tasks.map(t => listOf(t.id, t.title).catch(() => []))).then(lists => lists.flat()) //one may just have been deleted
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
  }, [taskId, conversationsKey, showAll, run]); //`tasks` is in conversationsKey

  /** Leaving the selected (New) row: it goes away, unless it holds a draft */
  function leaveNewRow() {
    if (newRowSelected)
      setNewRows(rows => rows.filter(t => t !== taskId));
  }

  function selectTask(id: string) {
    if (id !== taskId) {
      leaveNewRow();
      setConversations([]);
      setTaskDetails(null);
      setConvId("");
      setTaskId(id);
    }
  }

  /** Select a conversation in the list. With all workspaces listed, that also selects its workspace */
  function selectConversation(id: string) {
    if (id === convId)
      return;
    leaveNewRow();
    const rowTaskId = id.startsWith(newRowPrefix) ? id.slice(newRowPrefix.length) : conversations.find(c => c.id === id)?.taskId;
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
    focusPrompt.current = true;
  }

  /** Remove a (New) row, and the message you started in it */
  const discardNewRow = (row: ConversationItem) => {
    if (hasDraft(row.taskId, "") && !confirm("Discard the message you started for this new conversation?"))
      return;
    draft.clear({ taskId: row.taskId, convId: "" });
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
    }
  });

  const newTerminal = () => run(async () => setConvId(await api.startTerminal({ taskId })));

  const removeConversation = (conversation: ConversationItem | undefined) => run(async () => {
    if (!conversation)
      return;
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

  /** Send the message to the selected conversation. Without one, it starts a new conversation */
  const sendMessage = () => run(async () => {
    if ((!message.trim() && !attachments.length) || !taskId)
      return;
    const images = toPromptImages(attachments);
    const sent = { taskId, convId: conversation?.id ?? "" };
    if (conversation) {
      await api.sendMessage({ taskId, convId: conversation.id, text: message, images });
      draft.clear(sent);
    } else {
      const newConvId = await api.startConversation({ taskId, prompt: message, images, ...newConversationDefaults });
      draft.clear(sent);
      setNewRows(rows => rows.filter(t => t !== taskId));
      setConvId(newConvId);
    }
  });

  const canSend = Boolean(taskId) && (conversation ? conversation.canSend : true);

  /* The footer below the message box: the selected Claude conversation's permission mode and model, which change it
     right away, or without a selected conversation the defaults for new conversations */
  const claudeConversation = conversation?.type === "claude" ? conversation : null;
  const footerSettings = claudeConversation ?? newConversationDefaults;
  const changeFooterSetting = (change: Partial<NewConversationDefaults>) => {
    if (claudeConversation)
      void run(() => api.updateConversation({ taskId: claudeConversation.taskId, convId: claudeConversation.id, ...change }));
    else
      setNewConversationDefaults({ ...newConversationDefaults, ...change });
  };
  const shownSuggestion = conversation?.type === "claude" && canSend ? suggestion : "";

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

  const conversationColumns = useMemo((): GridColumn<ConversationItem>[] => [
    { key: "name", name: "Conversation", width: 200, render: c => `${c.type === "terminal" ? "❯ " : ""}${c.name}`, sortValue: c => c.name, cellClass: c => c.unread ? "unread" : undefined },
    ...showAll ? [{ key: "workspace", name: "Workspace", width: 140, render: (c: ConversationItem) => c.workspace, sortValue: (c: ConversationItem) => c.workspace }] : [],
    {
      key: "status", name: "Status", width: 160, sortValue: c => c.statusLabel, cellClass: c => `status status--${c.status}`, title: c => c.statusDetail || undefined,
      render: c => <>{c.statusLabel}{c.statusDetail && <span className="status__detail">: {c.statusDetail}</span>}{c.unread && <span className="status__unread" title="A turn ended since you last looked"> · Unread</span>}</>
    },
    { key: "last", name: "Last", width: 50, align: "end", render: c => isNewRow(c) ? "" : formatAge(c.lastMessage, now), sortValue: c => c.lastMessage, title: c => isNewRow(c) ? undefined : `Last message: ${new Date(c.lastMessage).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })}\nStarted: ${formatDate(c.started)}` }
  ], [showAll, now]);

  /** The (New) rows, at the top of the list: the selected workspace's, or with all workspaces listed every one's */
  const startedAt = useMemo(() => new Date().toISOString(), []);
  const newRowItems = tasks
    .filter(t => (showAll || t.id === taskId) && (newRows.includes(t.id) || hasDraft(t.id, "")))
    .map((t): ConversationItem => ({
      id: newRowId(t.id), taskId: t.id, workspace: t.title, name: "(New)", type: "claude", status: "draft", statusLabel: "Draft", statusDetail: "",
      cwd: "", started: startedAt, lastMessage: startedAt, canStop: false, canMove: false, canDismiss: false, canSend: true, archived: "",
      canArchive: false, nameFromClaude: true, permissionMode: "", model: "", unread: false
    }));
  const listRows = newRowItems.length ? [...newRowItems, ...shownConversations] : shownConversations;

  const conversationsPanel = (
    <div className="pane">
      {collapsed && <div className="pane__bar pane__header">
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
      </div>}
      <div className="pane__bar hint">{taskDetails ? taskDetails.workFolderError || taskDetails.workFolderPath : showAll ? "Select a conversation" : "Select a workspace"}</div>
      <div className="list">
        <Grid id="conversations" columns={conversationColumns} rows={listRows} rowKey={c => c.id} selected={convId} onSelect={selectConversation}
          onOpen={c => {
            if (isNewRow(c)) {
              focusPrompt.current = true;
              setConvId(c.id);
            } else
              setDialog("conversationSettings");
          }} rowClass={c => c.archived ? "conversation--archived" : undefined}
          drag={{ items: c => ({ "text/plain": c.name, ...c.canMove ? { [conversationDragType]: JSON.stringify({ taskId: c.taskId, convId: c.id }) } : {} }) }}
          menu={c => isNewRow(c) ? [{ label: "Discard…", action: () => discardNewRow(c) }] : [
            { label: "Open in Terminal", disabled: c.type !== "claude" || Boolean(c.archived), action: () => void run(() => api.openConversationInTerminal({ taskId: c.taskId, convId: c.id })) },
            { label: "Stop", disabled: !c.canStop, action: () => void run(() => api.stopConversation({ taskId: c.taskId, convId: c.id })) },
            { label: "Dismiss", disabled: !c.canDismiss, action: () => void run(() => api.dismissConversation({ taskId: c.taskId, convId: c.id })) },
            { label: "Archive", disabled: !c.canArchive, action: () => void archiveConversation(c) },
            { label: "Unarchive", disabled: !c.archived, action: () => void unarchiveConversation(c) },
            "separator",
            { label: "Settings…", action: () => setDialog("conversationSettings") },
            { label: "Move to workspace…", disabled: !c.canMove || tasks.length < 2, action: () => setDialog("moveConversation") },
            { label: "Remove from workspace…", action: () => void removeConversation(c) }
          ]} />
      </div>
      <div className="pane__bar pane__bar--bottom">
        <div className="buttons">
          <button disabled={conversation?.type !== "claude" || Boolean(conversation.archived)} onClick={() => void run(() => api.openConversationInTerminal({ taskId, convId }))}>Open in Terminal</button>
          <button disabled={!conversation?.canStop} onClick={() => void run(() => api.stopConversation({ taskId, convId }))}>Stop</button>
          <button disabled={!conversation} onClick={() => setDialog("conversationSettings")}>Settings…</button>
          <button disabled={!conversation} onClick={() => void removeConversation(conversation)}>Remove from workspace</button>
        </div>
        {conversation && <div className="hint">Working in {conversation.cwd}</div>}
        <label className="checkbox">
          <input type="checkbox" checked={Boolean(showArchived)} onChange={e => setShowArchived(e.target.checked ? "1" : "")} />
          Show archived conversations{archivedCount > 0 && ` (${archivedCount})`}
        </label>
      </div>
    </div>
  );

  //The conversations, with the workspace's todo list below them
  const conversationsAndTodos = (
    <Layout key="conversations" id="columns-conversations" orientation="vertical" sizes={[50, 50]}>{[
      conversationsPanel,
      <TodoPane key="todos" taskId={taskId} refresh={refresh} run={run} />
    ]}</Layout>
  );

  const chatPanel = (
    <div className="pane">
      {conversation?.type === "terminal"
        ? <TerminalPane taskId={taskId} convId={conversation.id} archived={Boolean(conversation.archived)} />
        : <>
          {conversation
            ? <ChatPane taskId={taskId} convId={conversation.id} onSuggestion={setSuggestion} />
            : <div className="empty">{!taskId ? "Select a workspace" : newRowSelected ? "Type the first message of the new conversation below" : "Select a conversation, or type a message to start one"}</div>}
          {conversation?.archived
            ? <div className="pane__bar pane__bar--bottom archived">
              <span>This conversation is archived, and read-only.</span>
              <button onClick={() => void unarchiveConversation(conversation)}>Unarchive</button>
            </div>
            : <div className="pane__bar pane__bar--bottom">
              <PromptInput className="message" rows={4} value={message} disabled={!task}
                placeholder={!task ? "Select a workspace first" : shownSuggestion ? `${shownSuggestion}  (Tab to accept)` : `Message Claude… (${describeSendKey(settings.sendKey)}, paste or drop images)`}
                textareaRef={draft.textareaRef} onChange={text => {
                  //Typing with no conversation selected starts a new one: it gets a (New) row, which holds the draft
                  if (!conversation && !newRowSelected && text)
                    newConversation(taskId);
                  draft.onChange(text);
                }} onSelect={draft.onSelect}
                attachments={attachments} onAttachmentsChange={update => {
                  if (!conversation && !newRowSelected)
                    newConversation(taskId);
                  draft.setAttachments(update);
                }}
                onKeyDown={e => {
                  if (e.key === "Tab" && !e.shiftKey && !message && shownSuggestion) {
                    e.preventDefault();
                    draft.setText(shownSuggestion);
                    return;
                  }
                  if (isSendKey(settings.sendKey, e)) {
                    e.preventDefault();
                    if (canSend)
                      void sendMessage();
                  }
                }} />
              <div className="message__footer">
                <PermissionModeSelect value={footerSettings.permissionMode} onChange={permissionMode => changeFooterSetting({ permissionMode })} />
                <ModelSelect value={footerSettings.model} onChange={model => changeFooterSetting({ model })} />
                {!conversation && <span className="hint">for new conversations</span>}
                <UsageMeter />
                <button className="primary message__send" disabled={!canSend || (!message.trim() && !attachments.length)} onClick={() => void sendMessage()}>Send</button>
              </div>
            </div>}
        </>}
    </div>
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
      {error && <div className="error error--bar" onClick={() => setError("")}>{error}</div>}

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

/** Resizable panels next to or below each other */
function Layout({ id, orientation, sizes, children }: { id: string; orientation: "horizontal" | "vertical"; sizes: number[]; children: ReactNode[] }) {
  return (
    <Group id={id} orientation={orientation} className="layout">
      {children.flatMap((child, idx) => [
        idx > 0 && <Separator key={`separator${idx}`} className="layout__separator" />,
        <Panel key={`panel${idx}`} id={`${id}-${idx}`} defaultSize={`${sizes[idx]}%`} minSize="10%">{child}</Panel>
      ])}
    </Group>
  );
}
