/* The Hooivork UI: the workspaces, the conversations of the selected workspace and the selected
   conversation. The lists are fetched through the API, and fetched again when the backend says
   something changed. The parts that a view of a single workspace shares with it are in conversations.ts,
   ConversationList, ConversationPane and TodoPane. The URL's hash follows the selection, and the selection the hash
   (see "Links to conversations" in doc/ui.md) */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type FolderRow, type WorkspaceRow } from "./api.ts";
import { ConversationDialog } from "./components/ConversationDialog.tsx";
import { ConversationList } from "./components/ConversationList.tsx";
import { ConversationPane } from "./components/ConversationPane.tsx";
import { Grid, type GridColumn } from "./components/Grid.tsx";
import { Layout } from "./components/Layout.tsx";
import { MoveConversationDialog } from "./components/MoveConversationDialog.tsx";
import { SettingsDialog } from "./components/SettingsDialog.tsx";
import { WelcomePane } from "./components/WelcomePane.tsx";
import { RestartRequestDialog } from "./components/RestartRequestDialog.tsx";
import { ResumeTurnsDialog } from "./components/ResumeTurnsDialog.tsx";
import { PairingRequestDialog } from "./components/PairingRequestDialog.tsx";
import { useNarrowScreen } from "./narrow.ts";
import { onThisComputer } from "./local.ts";
import { clearMcpRequest, useMcpRequest } from "./mcp.ts";
import { WorkspaceDialog, type NewWorkspacePrefill } from "./components/WorkspaceDialog.tsx";
import { TodoPane } from "./components/TodoPane.tsx";
import { UpdateIndicator } from "./components/UpdateIndicator.tsx";
import { askConfirm } from "./confirm.ts";
import { copyConversationLink, requestChatAnchor } from "./links.ts";
import { listenForNotifications } from "./notifications.ts";
import { showWaitingCount } from "./attentionbadge.ts";
import { addNewDraft, clearDraft, forgetEmptyDraft, hasDraft, isNewDraftId, loadDrafts, moveDraft, useNewDraftRows } from "./drafts.ts";
import { reuseRows } from "./reuserows.ts";
import { applyOrder, conversationDragType, makeNewRow, useBackendChanges, useConversations, useErrorBar, useReportView, type ConversationItem } from "./conversations.ts";
import { usePlugins } from "./plugins.ts";
import { readStored, readStoredJSON, storeJSON, useStoredState } from "./storedstate.ts";
import { conversationHash, conversationIdOfDraft, parseConversationHash, type ConversationLink } from "../shared/links.ts";
import { getSelectedFolder, rememberSelectedFolder, type SelectedFolder } from "./selectedfolders.ts";
import { getChangesRefreshKey, noChangeKeys, reportChangeKey, type ChangeKeys } from "./changeskey.ts";
import { useStableCallback } from "./stablecallback.ts";
import { ContextMenu, type MenuItem, type MenuPosition } from "./components/ContextMenu.tsx";

/** The pulldown's value for "All workspaces" */
const allWorkspaces = "*all*";

const workspaceRowKey = (t: WorkspaceRow) => t.id;
const workspaceRowClass = (t: WorkspaceRow) => t.archived ? "workspace--archived" : undefined;

/** The conversation last selected in each workspace (workspace id → conversation id), remembered in the browser so
    switching back to a workspace selects it again */
function readSelectedConversations(): Record<string, string> {
  const stored = readStoredJSON("selectedConversations");
  return stored && typeof stored === "object" ? stored as Record<string, string> : {};
}

function rememberSelectedConversation(workspaceId: string, convId: string) {
  const selected = readSelectedConversations();
  if (convId)
    selected[workspaceId] = convId;
  else
    delete selected[workspaceId];
  storeJSON("selectedConversations", selected);
}

/** The conversation to select when switching to a workspace: the one selected there before. A draft for a new
    conversation only if it still has a text, otherwise it went away when you left it */
function rememberedConversation(workspaceId: string): string {
  const id = readSelectedConversations()[workspaceId] ?? "";
  return isNewDraftId(id) && !hasDraft(workspaceId, id) ? "" : id;
}

/** The hash for a selection. A draft for a new conversation has the id of the conversation it becomes (see
    shared/links.ts), so sending it leaves the hash as it is */
function selectionHash(workspaceId: string, convId: string) {
  return workspaceId ? conversationHash({ workspaceId, convId: isNewDraftId(convId) ? conversationIdOfDraft(convId) : convId }) : "";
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
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([]);
  /** The list of workspaces was fetched: without any, the welcome page shows */
  const [workspacesLoaded, setWorkspacesLoaded] = useState(false);
  const [workspaceId, setWorkspaceId] = useStoredState("workspace", "", startLink?.workspaceId);
  const [convId, setConvId] = useState(() => startLink ? startLink.convId : workspaceId ? rememberedConversation(workspaceId) : "");
  /** The folder and changed file selected in the workspace (remembered per workspace, see selectedfolders.ts) */
  const [folderSel, setFolderSel] = useState<SelectedFolder>(() => workspaceId ? getSelectedFolder(workspaceId) : { folder: "", commit: "", file: "" });
  /** What the chat reported about its turn: the changes of the selected folder are fetched again when it changes */
  const [changeKeys, setChangeKeys] = useState<ChangeKeys>(noChangeKeys);
  /** The folders of the selected workspace, with the workspace they were fetched for: until they are, none are shown */
  const [folderRows, setFolderRows] = useState<{ workspaceId: string; rows: FolderRow[] }>({ workspaceId: "", rows: [] });
  /** "1": the conversation list also shows the archived conversations */
  const [showArchived, setShowArchived] = useStoredState("conversations.showArchived", "");
  /** "1": the workspaces list also shows the archived workspaces (a selected one is listed anyway) */
  const [showArchivedWorkspaces, setShowArchivedWorkspaces] = useStoredState("workspaces.showArchived", "");
  const { connected, refresh } = useBackendChanges();
  const { error, clearError, run } = useErrorBar();
  const [dialog, setDialog] = useState<"" | "workspace" | "newWorkspace" | "conversationSettings" | "moveConversation" | "settings">("");
  /** What the New workspace dialog is filled in with, and the page the Settings dialog opens on (the welcome page's
      links) */
  const [newWorkspacePrefill, setNewWorkspacePrefill] = useState<NewWorkspacePrefill>();
  const [settingsPage, setSettingsPage] = useState<string>();
  /** /mcp opens the settings too */
  const mcpRequest = useMcpRequest();
  /** The items the enabled plugins add to a workspace's context menu */
  //Not the ones that only do something on the computer Hooivork runs on (eg. Open in VS Code), on another device
  const workspaceActions = usePlugins().flatMap(p => p.workspaceActions).filter(a => onThisComputer || !a.local);
  /** The drafts for new conversations (of the workspaces whose drafts were fetched), see drafts.ts */
  const newDraftRows = useNewDraftRows();
  /** Increased to put the focus in the message box */
  const [focusRequest, setFocusRequest] = useState(0);

  const workspace = workspaces.find(t => t.id === workspaceId);
  /** The workspaces in the list: archived ones only when you asked for them, or when one is selected (opened through a link) */
  const shownWorkspaces = useMemo(() => showArchivedWorkspaces ? workspaces : workspaces.filter(t => !t.archived || t.id === workspaceId), [workspaces, showArchivedWorkspaces, workspaceId]);
  const archivedWorkspaceCount = workspaces.filter(t => t.archived).length;
  /** On a phone there is room for one thing at a time: the lists, or the selected conversation. The workspace is
      chosen in the pulldown above the conversations, as with the workspaces column collapsed */
  const narrow = useNarrowScreen();
  const [narrowView, setNarrowView] = useState<"lists" | "chat">(startLink?.convId ? "chat" : "lists");
  const collapsed = narrow || workspacesCollapsed === "1";
  /** The menu of the ☰ button (see narrowLists): where it shows, null when it is closed */
  const [mainMenu, setMainMenu] = useState<MenuPosition | null>(null);
  const closeMainMenu = useStableCallback(() => setMainMenu(null));
  /** On a phone, with a conversation shown: only the way back and what is shown */
  const narrowChat = narrow && narrowView === "chat" && workspaces.length > 0;
  /** Where ConversationPane puts its view menu in the bar above the chat on a phone */
  const [viewMenuSlot, setViewMenuSlot] = useState<HTMLElement | null>(null);
  const openNewWorkspace = () => {
    setNewWorkspacePrefill(undefined);
    setDialog("newWorkspace");
  };
  const openSettings = () => {
    setSettingsPage(undefined);
    setDialog("settings");
  };
  /** List the conversations of all workspaces. Selecting one also selects its workspace */
  const showAll = collapsed && conversationScope === "all";
  const { conversations, workspaceDetails, reset: resetConversations, reorder: reorderConversations, resetOrder: resetConversationOrder } = useConversations({ workspaceId, allOf: showAll ? shownWorkspaces : undefined, refreshKey: refresh, run });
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

  //Remember the selection per workspace. workspaceId and convId change together (React batches the updates)
  useEffect(() => {
    if (workspaceId)
      rememberSelectedConversation(workspaceId, convId);
  }, [workspaceId, convId]);

  /* The hash follows the selection. Selecting another conversation, or another workspace, adds a history entry, so
     Back goes back to the one before. Only filling in the hash is no new entry: when the page is opened without
     one, when a conversation is selected in a workspace where none was, and when no workspace is selected
     anymore */
  useEffect(() => {
    const hash = selectionHash(workspaceId, convId);
    if (location.hash === hash)
      return; //nothing changed, or the selection came from the hash
    const current = parseConversationHash(location.hash);
    if (!hash || !current || current.workspaceId === workspaceId && !current.convId)
      replaceHash(hash);
    else
      history.pushState(null, "", location.pathname + location.search + hash);
  }, [workspaceId, convId]);

  //The browser tab's title and favicon show how many conversations wait for you (see attentionbadge.ts)
  useEffect(() => {
    void showWaitingCount(workspaces.reduce((sum, t) => sum + t.waiting, 0));
  }, [workspaces]);

  useEffect(() => {
    let stopped = false;
    void run(async () => {
      const list = await api.listWorkspaces();
      if (!stopped) {
        setWorkspaces(current => reuseRows(current, list)); //in the order of the list: last updated first, unless you put them in an order of your own
        setWorkspacesLoaded(true);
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
    if (!workspaceId)
      return;
    void run(async () => {
      try {
        const rows = await api.listFolders({ workspaceId, convId: convId && !isNewDraftId(convId) ? convId : undefined });
        if (!stopped)
          setFolderRows({ workspaceId, rows });
      } catch (e) {
        if (!(e as Error).message.startsWith("No such workspace")) //it was deleted
          throw e;
      }
    });
    return () => {
      stopped = true;
    };
  }, [workspaceId, convId, refresh, run]);
  const shownFolders = folderRows.workspaceId === workspaceId ? folderRows.rows : null;
  //The folder selected in the workspace, or the primary one when the remembered one isn't there (any more)
  useEffect(() => {
    if (shownFolders?.length && !shownFolders.some(f => f.id === folderSel.folder))
      setFolderSel({ folder: shownFolders[0].id, commit: "", file: "" });
  }, [shownFolders, folderSel.folder]);
  useEffect(() => {
    if (workspaceId)
      rememberSelectedFolder(workspaceId, folderSel);
  }, [workspaceId, folderSel]);

  //With all workspaces listed, show the drafts for new conversations of each of them
  useEffect(() => {
    if (showAll)
      for (const t of workspaces)
        loadDrafts(t.id);
  }, [showAll, workspaces]);

  /** Leaving the selected draft for a new conversation: it goes away if it is empty */
  function leaveNewRow() {
    if (draftId)
      forgetEmptyDraft(workspaceId, draftId);
  }

  function selectWorkspace(id: string) {
    if (id !== workspaceId) {
      leaveNewRow();
      resetConversations();
      setConvId(id ? rememberedConversation(id) : "");
      setFolderSel(id ? getSelectedFolder(id) : { folder: "", commit: "", file: "" });
      setWorkspaceId(id);
    }
  }

  /** Select a conversation in the list. With all workspaces listed, that also selects its workspace */
  function selectConversation(id: string) {
    if (id === convId)
      return;
    leaveNewRow();
    const rowWorkspaceId = newDraftRows.find(row => row.id === id)?.workspaceId ?? conversations.find(c => c.id === id)?.workspaceId;
    if (rowWorkspaceId && rowWorkspaceId !== workspaceId)
      setWorkspaceId(rowWorkspaceId);
    setConvId(id);
  }

  /** Select what a link leads to: a workspace and, unless convId is "", one of its conversations */
  function selectLink(target: ConversationLink) {
    if (target.workspaceId !== workspaceId) {
      leaveNewRow();
      resetConversations();
    } else if (target.convId !== convId)
      leaveNewRow();
    setWorkspaceId(target.workspaceId); //also when it's the one the page was opened with, which isn't stored yet
    setConvId(target.convId);
    if (target.convId)
      setNarrowView("chat");
  }

  /** The current selection and selectLink, for what runs after an await or in an event listener */
  const latest = useRef({ workspaceId, convId, selectLink });
  latest.current = { workspaceId, convId, selectLink };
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
      const found = await api.resolveConversationLink({ workspaceId: link.workspaceId, convId: link.convId });
      if (following.current !== hash)
        return; //another link is followed since
      const target = found.workspaceId ? found : fallback;
      replaceHash(selectionHash(target.workspaceId, target.convId));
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
      const storedWorkspaceId = readStored("workspace") ?? "";
      void followLinkRef.current(startLink, { workspaceId: storedWorkspaceId, convId: storedWorkspaceId ? rememberedConversation(storedWorkspaceId) : "" });
    }
    function onNavigate() {
      const link = parseConversationHash(location.hash);
      const { workspaceId: currentWorkspaceId, convId: currentConvId } = latest.current;
      if (!link || location.hash === selectionHash(currentWorkspaceId, currentConvId) || location.hash === following.current)
        return;
      void followLinkRef.current(link, { workspaceId: currentWorkspaceId, convId: currentConvId });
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
    if (id !== workspaceId)
      selectWorkspace(id);
    else
      leaveNewRow();
    const newDraftId = addNewDraft(id);
    setConvId(newDraftId);
    setFocusRequest(n => n + 1);
    setNarrowView("chat");
    return newDraftId;
  }

  /** Remove a draft for a new conversation, and the message you started in it */
  const discardNewRow = async (row: ConversationItem) => {
    if (hasDraft(row.workspaceId, row.id) && !await askConfirm(`Discard ${row.name}, the message you started for a new conversation?`, "Discard"))
      return;
    clearDraft({ workspaceId: row.workspaceId, convId: row.id });
    if (convId === row.id)
      setConvId("");
  };

  //Clicking a desktop notification selects its conversation (see notifications.ts)
  const selectWorkspaceRef = useRef(selectWorkspace);
  selectWorkspaceRef.current = selectWorkspace;
  useEffect(() => listenForNotifications((notifiedWorkspaceId, notifiedConvId) => {
    selectWorkspaceRef.current(notifiedWorkspaceId);
    setConvId(notifiedConvId);
    setNarrowView("chat");
  }), []);

  const deleteWorkspace = (workspace: WorkspaceRow | undefined) => run(async () => {
    if (workspace && await askConfirm(`Delete workspace '${workspace.title}'?\n\nRunning Claude turns are stopped, and the logs of its conversations are deleted. Claude's own transcripts are kept. Its folders themselves are not touched.`, "Delete")) {
      await api.deleteWorkspace({ workspaceId: workspace.id });
      selectWorkspace("");
      rememberSelectedConversation(workspace.id, "");
    }
  });

  const removeConversation = (conversation: ConversationItem) => run(async () => {
    if (await askConfirm(`Remove '${conversation.name}' from this workspace?\n\nIts log is deleted. Claude's own transcript of it is kept.`, "Remove")) {
      await api.removeConversation({ workspaceId: conversation.workspaceId, convId: conversation.id });
      setConvId("");
    }
  });

  /** Archive a conversation. If archived ones aren't shown it disappears from the list, and so does the
      selection */
  const archiveConversation = (c: ConversationItem) => run(async () => {
    await api.archiveConversation({ workspaceId: c.workspaceId, convId: c.id });
    if (!showArchived && c.id === convId)
      setConvId("");
  });

  const unarchiveConversation = (c: ConversationItem) => run(() => api.unarchiveConversation({ workspaceId: c.workspaceId, convId: c.id }));

  /** Archive a workspace. If archived ones aren't shown it disappears from the list, and so does the selection */
  const archiveWorkspace = (t: WorkspaceRow) => run(async () => {
    await api.archiveWorkspace({ workspaceId: t.id });
    if (!showArchivedWorkspaces && t.id === workspaceId)
      selectWorkspace("");
  });

  const unarchiveWorkspace = (t: WorkspaceRow) => run(() => api.unarchiveWorkspace({ workspaceId: t.id }));

  /** Unarchive what the banner of the chat is about: the workspace, when it is archived (its conversations are too) */
  const unarchiveShown = (c: ConversationItem) => c.workspaceArchived ? run(() => api.unarchiveWorkspace({ workspaceId: c.workspaceId })) : unarchiveConversation(c);

  /** Move a conversation to another workspace, and select it there */
  const moveConversation = (from: { workspaceId: string; convId: string }, targetWorkspaceId: string) => run(async () => {
    if (from.workspaceId === targetWorkspaceId)
      return;
    await api.moveConversation({ ...from, targetWorkspaceId });
    moveDraft(from.convId, from.workspaceId, targetWorkspaceId);
    selectWorkspace(targetWorkspaceId);
    setConvId(from.convId);
  });

  const workspaceColumns = useMemo((): GridColumn<WorkspaceRow>[] => [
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
  const onWorkspaceSelect = useStableCallback(selectWorkspace);
  const onWorkspaceOpen = useStableCallback(() => setDialog("workspace"));
  const workspaceEmptyMenu = useStableCallback(() => [
    { label: "New workspace", action: () => {
      setNewWorkspacePrefill(undefined);
      setDialog("newWorkspace");
    } },
    ...workspaces.some(t => t.ordered) ? [{ label: "Reset order", action: () => void run(() => api.setWorkspaceOrder({ ids: null })) }] : []
  ]);
  /** Dragging a workspace to another place in the list: shown right away, stored by the backend */
  const onWorkspaceReorder = useStableCallback((ids: string[]) => {
    setWorkspaces(current => applyOrder(current, ids));
    void run(() => api.setWorkspaceOrder({ ids }));
  });
  const onWorkspaceDrop = useStableCallback((t: WorkspaceRow, data: string) => {
    const from = JSON.parse(data) as { workspaceId: string; convId: string };
    if (from.workspaceId !== t.id)
      void moveConversation(from, t.id);
  });
  const workspaceDrop = useMemo(() => ({ type: conversationDragType, canDrop: (t: WorkspaceRow) => !t.archived, onDrop: onWorkspaceDrop }), [onWorkspaceDrop]);
  const workspaceReorder = useMemo(() => ({ onReorder: onWorkspaceReorder }), [onWorkspaceReorder]);
  const workspaceMenu = useStableCallback((t: WorkspaceRow) => [
    { label: "New conversation", disabled: Boolean(t.archived), action: () => newConversation(t.id) },
    ...workspaceActions.length ? ["separator" as const] : [],
    ...workspaceActions.map(a => ({ label: a.title, action: () => void run(() => api.runWorkspaceAction({ workspaceId: t.id, actionId: a.id })) })),
    "separator" as const,
    { label: "Copy link", action: () => copyConversationLink({ workspaceId: t.id, convId: "" }) },
    { label: "Properties…", action: () => setDialog("workspace") },
    "separator" as const,
    { label: "Archive", disabled: !t.canArchive, action: () => void archiveWorkspace(t) },
    { label: "Unarchive", disabled: !t.archived, action: () => void unarchiveWorkspace(t) },
    "separator" as const,
    { label: "Delete…", action: () => void deleteWorkspace(t) }
  ]);

  const workspacesPanel = (
    <div className="pane">
      <div className="pane__bar pane__header">
        <strong>Workspaces</strong>
        <button className="pane__collapse" title="Collapse the workspaces column" onClick={() => setWorkspacesCollapsed("1")}>«</button>
      </div>
      <div className="list">
        <Grid id="workspaces" columns={workspaceColumns} rows={shownWorkspaces} rowKey={workspaceRowKey} selected={workspaceId} onSelect={onWorkspaceSelect}
          onOpen={onWorkspaceOpen} emptyMenu={workspaceEmptyMenu} rowClass={workspaceRowClass}
          empty={workspaces.length ? "All workspaces are archived. Tick Show archived workspaces to see them." : "No workspaces yet. Add one with New workspace."}
          drop={workspaceDrop} reorder={workspaceReorder} menu={workspaceMenu} />
      </div>
      <div className="pane__bar pane__bar--bottom">
        <label className="checkbox">
          <input type="checkbox" checked={Boolean(showArchivedWorkspaces)} onChange={e => setShowArchivedWorkspaces(e.target.checked ? "1" : "")} />
          Show archived workspaces{archivedWorkspaceCount > 0 && ` (${archivedWorkspaceCount})`}
        </label>
      </div>
    </div>
  );

  /** The drafts for new conversations, at the top of the list: the selected workspace's, or with all workspaces
      listed every one's */
  const startedAt = useMemo(() => new Date().toISOString(), []);
  const listRows = useMemo(() => {
    const newRowItems = newDraftRows.flatMap(row => {
      const t = workspaces.find(t => t.id === row.workspaceId);
      return t && (showAll || t.id === workspaceId) ? [makeNewRow(t, row, startedAt)] : [];
    });
    return newRowItems.length ? [...newRowItems, ...shownConversations] : shownConversations;
  }, [newDraftRows, workspaces, showAll, workspaceId, startedAt, shownConversations]);

  /** On a phone, with the lists shown: what the toolbar's buttons do is in a menu, under the ☰ button next to the
      workspace pulldown. Not without workspaces: then the welcome page shows, below the toolbar */
  const narrowLists = narrow && !narrowChat && !(workspacesLoaded && !workspaces.length);
  const mainMenuItems: MenuItem[] = [
    { label: "New workspace", action: openNewWorkspace },
    { label: "New conversation", disabled: !workspace || Boolean(workspace.archived), action: () => newConversation(workspaceId) },
    ...workspaceActions.filter(a => a.toolbar).map(a => ({ label: a.title, disabled: !workspace, action: () => void run(() => api.runWorkspaceAction({ workspaceId, actionId: a.id })) })),
    { label: "Properties…", disabled: !workspace, action: () => setDialog("workspace") },
    { label: "Delete workspace", disabled: !workspace, action: () => void deleteWorkspace(workspace) },
    "separator",
    { label: "Settings", action: openSettings }
  ];

  const workspaceSelect = collapsed && <div className="pane__bar pane__header">
    {narrowLists && <button className="pane__menu" aria-label="Menu" aria-haspopup="menu" aria-expanded={Boolean(mainMenu)} onClick={e => {
      const rect = e.currentTarget.getBoundingClientRect();
      setMainMenu({ x: rect.left, y: rect.bottom + 4 });
    }}>☰</button>}
    <select className="pane__select" aria-label="Workspace" value={showAll ? allWorkspaces : workspaceId} onChange={e => {
      setConversationScope(e.target.value === allWorkspaces ? "all" : "");
      if (e.target.value !== allWorkspaces)
        selectWorkspace(e.target.value);
    }}>
      {!showAll && !workspace && <option value="">Select a workspace</option>}
      <option value={allWorkspaces}>All workspaces</option>
      {shownWorkspaces.map(t => <option key={t.id} value={t.id}>{t.archived ? `${t.title} (archived)` : t.title}</option>)}
    </select>
    {!narrow && <button className="pane__collapse" title="Show the workspaces column" onClick={() => setWorkspacesCollapsed("")}>»</button>}
    {narrowLists && onThisComputer && <UpdateIndicator />}
    {narrowLists && !connected && <span className="toolbar__offline">Disconnected…</span>}
  </div>;

  //The conversations, with the workspace's todo list below them
  /** The selected folder, if it is a git checkout: its changed files and the diff of the selected one show above a
      Claude conversation */
  const changesFolder = shownFolders?.find(f => f.id === folderSel.folder)?.checkout ? folderSel.folder : "";
  const changesRefreshKey = getChangesRefreshKey(changeKeys, conversationId);

  const onConversationSelect = useStableCallback(selectConversation);
  /** On a phone, a tap on a conversation shows it, also when it was selected already */
  const onConversationPress = useStableCallback((c: ConversationItem) => {
    selectConversation(c.id);
    setNarrowView("chat");
  });
  const onShowArchivedChange = useStableCallback((show: boolean) => setShowArchived(show ? "1" : ""));
  const onOpenNewRow = useStableCallback((c: ConversationItem) => {
    setConvId(c.id);
    setFocusRequest(n => n + 1);
  });
  const onDiscardNewRow = useStableCallback(discardNewRow);
  const onConversationSettings = useStableCallback(() => setDialog("conversationSettings"));
  const onNewConversation = useStableCallback(() => newConversation(workspaceId));
  const onMoveConversation = useStableCallback(() => setDialog("moveConversation"));
  const onArchiveConversation = useStableCallback((c: ConversationItem) => void archiveConversation(c));
  const onUnarchiveConversation = useStableCallback((c: ConversationItem) => void unarchiveConversation(c));
  const onRemoveConversation = useStableCallback((c: ConversationItem) => void removeConversation(c));
  /** The conversations can be put in an order of your own: those of one workspace, not an archived one */
  const canOrderConversations = !showAll && Boolean(workspace) && !workspace?.archived;
  //The Changes tab (memo too): selecting a folder, an entry of its commit list or a changed file
  const onFolderSelect = useStableCallback((id: string) => setFolderSel({ folder: id, commit: "", file: "" }));
  const onCommitSelect = useStableCallback((commit: string) => setFolderSel(sel => ({ ...sel, commit, file: "" })));
  const onFileChange = useStableCallback((file: string) => setFolderSel(sel => ({ ...sel, file })));

  const conversationsAndTodos = (
    <Layout key="conversations" id="columns-conversations-todos" orientation="vertical" sizes={[60, 40]}>{[
      <ConversationList key="conversations" rows={listRows} selected={convId} onSelect={onConversationSelect} onRowPress={narrow ? onConversationPress : undefined} showWorkspace={showAll}
        header={workspaceSelect} hint={workspaceDetails ? workspaceDetails.workFolderError || workspaceDetails.workFolderPath : showAll ? "Select a conversation" : "Select a workspace"}
        archivedCount={archivedCount} showArchived={Boolean(showArchived)} onShowArchivedChange={onShowArchivedChange}
        onOpenNewRow={onOpenNewRow} onDiscardNewRow={onDiscardNewRow} onSettings={onConversationSettings}
        onNew={workspace && !workspace.archived ? onNewConversation : undefined}
        onMove={workspaces.length >= 2 ? onMoveConversation : undefined}
        onArchive={onArchiveConversation} onUnarchive={onUnarchiveConversation} onRemove={onRemoveConversation}
        onReorder={canOrderConversations ? reorderConversations : undefined}
        onResetOrder={canOrderConversations && conversations.some(c => c.ordered) ? resetConversationOrder : undefined} run={run} />,
      <TodoPane key="todos" workspaceId={workspaceId} refresh={refresh} run={run} />
    ]}</Layout>
  );

  const chatPanel = workspacesLoaded && !workspaces.length ? (
    <WelcomePane
      onOpenPlugins={() => {
        setSettingsPage("plugins");
        setDialog("settings");
      }}
      onNewWorkspace={prefill => {
        setNewWorkspacePrefill(prefill);
        setDialog("newWorkspace");
      }} />
  ) : (
    <ConversationPane workspaceId={workspaceId} workspaceAccount={workspace?.account ?? ""} hasWorkspace={Boolean(workspace)} conversation={conversation} draftId={draftId} focusRequest={focusRequest}
      onNewConversation={() => newConversation(workspaceId)}
      onStarted={setConvId}
      onForked={newConvId => {
        setConvId(newConvId);
        setFocusRequest(n => n + 1);
      }}
      onArchive={c => void archiveConversation(c)} onUnarchive={c => void unarchiveShown(c)}
      folders={shownFolders} selectedFolder={folderSel.folder} onFolderSelect={onFolderSelect}
      diffFolder={changesFolder} selectedCommit={folderSel.commit} onCommitSelect={onCommitSelect} selectedFile={folderSel.file} onFileChange={onFileChange} changesRefreshKey={changesRefreshKey} onChangeKey={onChangeKey} viewMenuSlot={narrowChat ? viewMenuSlot : null} run={run} />
  );

  return (
    <div className="app">
      {narrowChat ? <header className="toolbar toolbar--chat">
        <button className="toolbar__back" onClick={() => setNarrowView("lists")} title="Back to the conversations" aria-label="Back to the conversations">‹</button>
        <strong className="toolbar__name">{conversation?.name ?? (draftId ? "New conversation" : workspace?.title ?? "Hooivork")}</strong>
        {/* The conversation's view menu (Chat, Changes, Browser), which ConversationPane puts here */}
        <span className="toolbar__view" ref={setViewMenuSlot} />
        {!connected && <span className="toolbar__offline">Disconnected…</span>}
      </header> : narrowLists ? null : <header className="toolbar">
        <strong className="toolbar__title">Hooivork</strong>
        <button onClick={openNewWorkspace}>New workspace</button>
        <button disabled={!workspace || Boolean(workspace.archived)} onClick={() => newConversation(workspaceId)}>New conversation</button>
        {workspaceActions.filter(a => a.toolbar).map(a => <button key={a.id} disabled={!workspace} onClick={() => void run(() => api.runWorkspaceAction({ workspaceId, actionId: a.id }))}>{a.title}</button>)}
        <button disabled={!workspace} onClick={() => setDialog("workspace")}>Properties</button>
        <button disabled={!workspace} onClick={() => void deleteWorkspace(workspace)}>Delete</button>
        <span className="toolbar__spacer" />
        {/* About the checkout on the computer Hooivork runs on: not on another device */}
        {onThisComputer && <UpdateIndicator />}
        {!connected && <span className="toolbar__offline">Disconnected, reconnecting…</span>}
        <button onClick={openSettings}>Settings</button>
      </header>}
      {mainMenu && narrowLists && <ContextMenu items={mainMenuItems} position={mainMenu} onClose={closeMainMenu} />}
      {error && <div className="error error--bar" onClick={clearError}>{error}</div>}

      {narrow
        ? <div className="app__single">{narrowChat || (workspacesLoaded && !workspaces.length) ? chatPanel : conversationsAndTodos}</div>
        : collapsed
        ? <Layout key="collapsed" id="columns-collapsed" orientation="horizontal" sizes={[30, 70]}>{[conversationsAndTodos, chatPanel]}</Layout>
        : <Layout key="columns" id="columns" orientation="horizontal" sizes={[30, 20, 50]}>{[workspacesPanel, conversationsAndTodos, chatPanel]}</Layout>}

      {dialog === "workspace" && workspaceId && <WorkspaceDialog workspaceId={workspaceId} onClose={() => setDialog("")} />}
      {dialog === "newWorkspace" && <WorkspaceDialog workspaceId="" prefill={newWorkspacePrefill} onClose={() => setDialog("")} onAdded={selectWorkspace} />}
      {(dialog === "settings" || mcpRequest) && <SettingsDialog initialPage={mcpRequest ? "mcp" : settingsPage}
        mcp={mcpRequest ?? { workspaceId: workspace?.id, convId: conversation?.id, server: "" }}
        onClose={() => {
          clearMcpRequest();
          setDialog("");
        }} />}
      <ResumeTurnsDialog />
      <RestartRequestDialog />
      <PairingRequestDialog />
      {dialog === "conversationSettings" && conversation && <ConversationDialog key={conversation.id} workspaceId={workspaceId} conversation={conversation} onClose={() => setDialog("")} />}
      {dialog === "moveConversation" && conversation && <MoveConversationDialog conversation={conversation} workspaces={workspaces} onClose={() => setDialog("")}
        onMoved={targetWorkspaceId => {
          moveDraft(conversation.id, conversation.workspaceId, targetWorkspaceId);
          selectWorkspace(targetWorkspaceId);
          setConvId(conversation.id);
        }} />}
    </div>
  );
}
