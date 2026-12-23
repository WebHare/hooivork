/* The UI in a VS Code webview: one workspace, with its conversations, its todo list and the selected conversation.
   Built from the same parts as App.tsx (conversations.ts, ConversationList, ConversationPane, TodoPane). See
   doc/vscode-extension.md */

import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import { ConversationDialog } from "../components/ConversationDialog.tsx";
import { SettingsDialog } from "../components/SettingsDialog.tsx";
import { clearMcpRequest, useMcpRequest } from "../mcp.ts";
import { ConversationList } from "../components/ConversationList.tsx";
import { ConversationPane } from "../components/ConversationPane.tsx";
import { Layout } from "../components/Layout.tsx";
import { TodoPane } from "../components/TodoPane.tsx";
import { makeNewRow, useBackendChanges, useConversations, useErrorBar, useReportView, type ConversationItem } from "../conversations.ts";
import { addNewDraft, clearDraft, forgetEmptyDraft, hasDraft, isNewDraftId, useNewDraftRows } from "../drafts.ts";
import { askConfirm } from "../confirm.ts";
import { useStoredState } from "../storedstate.ts";
import { setConversationLinkOpener } from "../links.ts";
import { chooseWorkspace, onSelectConversation, openInBrowser, setup, updateExtension, useExtensionStatus } from "./host.ts";

export function WorkspaceView() {
  const { status } = useExtensionStatus();
  //Another protocol than the backend's: the workspace can't be shown, only the update
  if (status?.incompatible)
    return (
      <div className="app vscode-problem">
        <ExtensionStatusBar />
      </div>
    );
  if (!setup.workspaceId)
    return (
      <div className="app vscode-problem">
        <ExtensionStatusBar />
        <p>{setup.problem || "This window isn't a Hooivork workspace."}</p>
        <button className="primary" onClick={chooseWorkspace}>Choose a workspace…</button>
      </div>
    );
  return <WorkspaceContent workspaceId={setup.workspaceId} />;
}

/** Says when the extension is out of date (or newer than the backend), with Update. See "Keeping it up to date" in
    doc/vscode-extension.md */
function ExtensionStatusBar() {
  const { status, update } = useExtensionStatus();
  if (!status)
    return null;
  const versions = `This extension: ${status.extensionVersion}. Hooivork: ${status.backendVersion}.`;
  if (status.state === "backendOlder")
    return (
      <div className="vscode-update" role="status">
        <span>
          {status.incompatible ? "This extension is newer than Hooivork and can't work with it. " : "This extension is newer than Hooivork. "}
          Restart or update Hooivork. <span className="vscode-update__versions">{versions}</span>
        </span>
      </div>
    );
  return (
    <div className="vscode-update" role="status">
      <span>
        {update.done ? "The extension was updated. Reload the window to use it. "
          : status.incompatible ? "This extension is too old for Hooivork: update it to show the workspace. "
            : "This extension is out of date. "}
        <span className="vscode-update__versions">{versions}</span>
        {update.error && <span className="vscode-update__error"> {update.error}</span>}
      </span>
      {!update.done && <button className="primary" disabled={update.busy} onClick={updateExtension}>{update.busy ? "Updating…" : "Update"}</button>}
    </div>
  );
}

function WorkspaceContent({ workspaceId }: { workspaceId: string }) {
  const [convId, setConvId] = useState("");
  /** "1": the conversation list also shows the archived conversations */
  const [showArchived, setShowArchived] = useStoredState("conversations.showArchived", "");
  const { connected, refresh } = useBackendChanges();
  const { error, clearError, run } = useErrorBar();
  const [dialog, setDialog] = useState<"" | "conversationSettings">("");
  const mcpRequest = useMcpRequest();
  /** The drafts for new conversations: added by New conversation or by typing with no conversation selected */
  const newDraftRows = useNewDraftRows().filter(row => row.workspaceId === workspaceId);
  const [focusRequest, setFocusRequest] = useState(0);

  const { conversations, workspaceDetails, reorder, resetOrder } = useConversations({ workspaceId, refreshKey: refresh, run });
  /** Archived ones only when you asked for them, or when one is selected (opened through a link) */
  const shownConversations = useMemo(() => showArchived ? conversations : conversations.filter(c => !c.archived || c.id === convId), [conversations, showArchived, convId]);
  const archivedCount = conversations.length - conversations.filter(c => !c.archived).length;
  const conversation = shownConversations.find(c => c.id === convId);
  /** The selected draft for a new conversation, "" if none */
  const draftId = isNewDraftId(convId) ? convId : "";

  const narrow = useNarrow();

  useReportView(convId);

  //Show on a notification of the extension selects its conversation
  useEffect(() => onSelectConversation(setConvId), []);

  /* A link in the chat to a conversation of this workspace selects it here. One to another workspace (or a
     conversation that moved there) opens in the browser: the view shows only its own workspace */
  const latest = useRef({ selectConversation, run });
  latest.current = { selectConversation, run };
  useEffect(() => {
    setConversationLinkOpener(setup.origin ?? "", link => void latest.current.run(async () => {
      const found = await api.resolveConversationLink(link);
      if (found.workspaceId === workspaceId)
        latest.current.selectConversation(found.convId);
      else if (found.workspaceId)
        openInBrowser(found);
      if (found.problem)
        throw new Error(found.problem);
    }));
    return () => setConversationLinkOpener("", null);
  }, [workspaceId]);

  function selectConversation(id: string) {
    if (id === convId)
      return;
    if (draftId)
      forgetEmptyDraft(workspaceId, draftId); //an empty draft goes away when you leave it
    setConvId(id);
  }

  function newConversation() {
    if (draftId)
      forgetEmptyDraft(workspaceId, draftId);
    const newDraftId = addNewDraft(workspaceId);
    setConvId(newDraftId);
    setFocusRequest(n => n + 1);
    return newDraftId;
  }

  const discardNewRow = async (row: ConversationItem) => {
    if (hasDraft(workspaceId, row.id) && !await askConfirm(`Discard ${row.name}, the message you started for a new conversation?`, "Discard"))
      return;
    clearDraft({ workspaceId, convId: row.id });
    if (convId === row.id)
      setConvId("");
  };

  const removeConversation = (c: ConversationItem) => run(async () => {
    if (await askConfirm(`Remove '${c.name}' from this workspace?\n\nIts log is deleted. Claude's own transcript of it is kept.`, "Remove")) {
      await api.removeConversation({ workspaceId, convId: c.id });
      setConvId("");
    }
  });

  const archiveConversation = (c: ConversationItem) => run(async () => {
    await api.archiveConversation({ workspaceId, convId: c.id });
    if (!showArchived && c.id === convId)
      setConvId("");
  });

  const unarchiveConversation = (c: ConversationItem) => run(() => api.unarchiveConversation({ workspaceId, convId: c.id }));

  /** The conversations can be put in an order of your own, unless the workspace is archived */
  const canOrder = Boolean(workspaceDetails) && !conversations.some(c => c.workspaceArchived);
  const startedAt = useMemo(() => new Date().toISOString(), []);
  const listRows = workspaceDetails
    ? [...newDraftRows.map(row => makeNewRow({ id: workspaceId, title: workspaceDetails.title }, row, startedAt)), ...shownConversations]
    : shownConversations;

  const list = (
    <ConversationList key="conversations" rows={listRows} selected={convId} onSelect={selectConversation} showWorkspace={false} compact={narrow}
      hint={workspaceDetails ? workspaceDetails.workFolderError || workspaceDetails.workFolderPath : ""}
      archivedCount={archivedCount} showArchived={Boolean(showArchived)} onShowArchivedChange={show => setShowArchived(show ? "1" : "")}
      onOpenNewRow={c => {
        setConvId(c.id);
        setFocusRequest(n => n + 1);
      }}
      onDiscardNewRow={discardNewRow} onSettings={() => setDialog("conversationSettings")}
      onNew={workspaceDetails ? () => newConversation() : undefined}
      onArchive={c => void archiveConversation(c)} onUnarchive={c => void unarchiveConversation(c)} onRemove={c => void removeConversation(c)}
      onReorder={canOrder ? reorder : undefined} onResetOrder={canOrder && conversations.some(c => c.ordered) ? resetOrder : undefined} run={run} />
  );
  const todos = <TodoPane key="todos" workspaceId={workspaceId} refresh={refresh} run={run} />;
  const pane = (
    <ConversationPane key="conversation" workspaceId={workspaceId} workspaceAccount={workspaceDetails?.account ?? ""} hasWorkspace={Boolean(workspaceDetails)} conversation={conversation} draftId={draftId}
      focusRequest={focusRequest} onNewConversation={newConversation}
      onStarted={setConvId}
      onForked={newConvId => {
        setConvId(newConvId);
        setFocusRequest(n => n + 1);
      }}
      onArchive={c => void archiveConversation(c)} onUnarchive={c => void unarchiveConversation(c)} run={run} />
  );

  return (
    <div className="app">
      <header className="toolbar">
        <strong className="toolbar__title" title={workspaceDetails?.workFolderPath}>{workspaceDetails?.title ?? "Hooivork"}</strong>
        <button disabled={!workspaceDetails} onClick={() => newConversation()}>New conversation</button>
        <span className="toolbar__spacer" />
        {!connected && <span className="toolbar__offline">Disconnected, reconnecting…</span>}
        <button onClick={chooseWorkspace} title="Show another Hooivork workspace in this window">Workspace…</button>
      </header>
      <ExtensionStatusBar />
      {error && <div className="error error--bar" onClick={clearError}>{error}</div>}

      {narrow
        ? <Layout key="narrow" id="vscode-narrow" orientation="vertical" sizes={[30, 15, 55]}>{[list, todos, pane]}</Layout>
        : <Layout key="wide" id="vscode-wide" orientation="horizontal" sizes={[35, 65]}>{[
          <Layout key="conversations" id="vscode-wide-conversations" orientation="vertical" sizes={[60, 40]}>{[list, todos]}</Layout>,
          pane
        ]}</Layout>}

      {/* The settings are Hooivork's own UI's: here only the page /mcp opens */}
      {mcpRequest && <SettingsDialog initialPage="mcp" only mcp={mcpRequest} onClose={clearMcpRequest} />}
      {dialog === "conversationSettings" && conversation && <ConversationDialog key={conversation.id} workspaceId={workspaceId} conversation={conversation} onClose={() => setDialog("")} />}
    </div>
  );
}

/** Narrower than this, the panes are stacked: a webview in a side bar */
const narrowWidth = 700;

/** Whether the webview is narrow, updated when it is resized */
function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.innerWidth < narrowWidth);
  useEffect(() => {
    const update = () => setNarrow(window.innerWidth < narrowWidth);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return narrow;
}
