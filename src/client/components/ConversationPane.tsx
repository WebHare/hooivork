/* The selected conversation: a chat with the message box below it. With a draft for a new conversation
   selected (or nothing), the message box (MessageBox) starts a new one. Tabs above switch between the chat, the
   Changes tab (the workspace's folders, their commits, changed files and diffs, see "Folders and changes" in
   doc/ui.md) and, while the conversation's browser is open (see doc/browser.md), the Browser tab. It switches to the
   Browser tab by itself when the browser opens; the Browser tab's × closes the browser. On a phone the tabs are a
   menu in the bar above the chat instead (see "On a phone" in doc/ui.md) */

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ContextMenu, type MenuItem, type MenuPosition } from "./ContextMenu.tsx";
import { api, type ClaudeTask, type ContextStats, type FolderRow } from "../api.ts";
import type { ConversationItem, Run } from "../conversations.ts";
import { restoreToDraft } from "../drafts.ts";
import { BlockerBar } from "./BlockerBar.tsx";
import { TaskBar } from "./TaskBar.tsx";
import { LeftForYouBar } from "./LeftForYouBar.tsx";
import { ChatPane } from "./ChatPane.tsx";
import { ChangedFiles } from "./ChangedFiles.tsx";
import { CommitList, shownEntryKey, useCommitEntries } from "./CommitList.tsx";
import { FileDiff } from "./FileDiff.tsx";
import { FolderList } from "./FolderList.tsx";
import { Layout } from "./Layout.tsx";
import { useNarrowScreen } from "../narrow.ts";
import { QuestionBar } from "./QuestionBar.tsx";
import { MessageBox } from "./MessageBox.tsx";
import { BrowserPane } from "./BrowserPane.tsx";
import { useBrowserState } from "../browser.ts";
import { fromPromptFiles, fromPromptImages } from "./PromptInput.tsx";

export interface ConversationPaneProps {
  /** The workspace, "" if none is selected */
  workspaceId: string;
  /** The id of the workspace's Claude account, "" for the default one */
  workspaceAccount?: string;
  /** The workspace exists (it is in the list): without it the message box is disabled */
  hasWorkspace: boolean;
  /** The selected conversation, if any (a draft for a new conversation isn't one) */
  conversation: ConversationItem | undefined;
  /** The id of the selected draft for a new conversation, "" if none is selected */
  draftId: string;
  /** Increase to put the focus in the message box */
  focusRequest: number;
  /** You started typing without a selected conversation or draft: add a draft for a new conversation and select
      it. Returns its id */
  onNewConversation: () => string;
  /** A new conversation was started from the message box */
  onStarted: (convId: string) => void;
  /** The conversation was forked: select the fork (its message box has the message to send again) */
  onForked: (convId: string) => void;
  /** Archive the conversation (from the message box's overlay once its prompt cache expired) */
  onArchive: (c: ConversationItem) => void;
  onUnarchive: (c: ConversationItem) => void;
  /** The workspace's folders, or null while they're fetched */
  folders?: FolderRow[] | null;
  /** The selected folder's id, "" for none */
  selectedFolder?: string;
  onFolderSelect?: (id: string) => void;
  /** The selected folder's id when it is a git checkout (its changed files and their diffs show), "" otherwise */
  diffFolder?: string;
  /** The entry of the folder's commit list selected ("unstaged", "staged" or a commit's id, "" for the first) */
  selectedCommit?: string;
  onCommitSelect?: (commit: string) => void;
  /** The changed file selected in that folder, "" for none */
  selectedFile?: string;
  onFileChange?: (file: string) => void;
  /** Changes whenever the folder's changes may have changed (see App) */
  changesRefreshKey?: string;
  /** Gets the key that changes when the chat's turn changes (see ChatPane's onChangeKey) */
  onChangeKey?: (key: string) => void;
  /** On a phone: the place in the bar above the chat for the view menu, which then replaces the row of tabs */
  viewMenuSlot?: HTMLElement | null;
  run: Run;
}

/** The tabs of a conversation */
type ConversationTab = "chat" | "changes" | "browser";

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

/** ⌘F on a Mac (where Ctrl+F moves the cursor in a text field), Ctrl+F elsewhere */
function isFindKey(event: KeyboardEvent) {
  return event.key.toLowerCase() === "f" && !event.altKey && !event.shiftKey && (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
}

export function ConversationPane({ workspaceId, workspaceAccount = "", hasWorkspace, conversation, draftId, focusRequest, onNewConversation, onStarted, onForked, onArchive, onUnarchive, folders, selectedFolder = "", onFolderSelect = () => { }, diffFolder = "", selectedCommit = "", onCommitSelect = () => { }, selectedFile = "", onFileChange = () => { }, changesRefreshKey = "", onChangeKey, viewMenuSlot = null, run }: ConversationPaneProps) {
  const [suggestion, setSuggestion] = useState("");
  const [context, setContext] = useState<{ stats: ContextStats | null; running: boolean } | null>(null);
  const onContext = useCallback((stats: ContextStats | null, running: boolean) => setContext({ stats, running }), []);
  /** Claude's own task list in the conversation, as the chat last got it */
  const [tasks, setTasks] = useState<ClaudeTask[]>([]);
  const handledFocusRequest = useRef(0);
  /** The commit list of the selected git checkout, and the entry shown in it */
  const commitEntries = useCommitEntries(workspaceId, diffFolder, changesRefreshKey);
  const shownCommit = shownEntryKey(commitEntries.entries, selectedCommit);
  const convId = conversation?.id ?? "";
  const browser = useBrowserState(conversation?.id);
  const browserOpen = Boolean(browser);
  /** The tab shown per conversation, while the page is loaded. The chat when none was chosen */
  const narrow = useNarrowScreen();
  const [tabs, setTabs] = useState<ReadonlyMap<string, ConversationTab>>(new Map);
  const showTab = useCallback((id: string, tab: ConversationTab) => setTabs(current => {
    if ((current.get(id) ?? "chat") === tab)
      return current;
    const changed = new Map(current);
    changed.set(id, tab);
    return changed;
  }), []);
  //Show the Browser tab when the browser opens (Claude's browser_open, while you look), the chat when it closes
  const wasOpen = useRef({ convId, open: browserOpen });
  useEffect(() => {
    if (wasOpen.current.convId === convId && wasOpen.current.open !== browserOpen) {
      if (browserOpen)
        showTab(convId, "browser");
      else
        setTabs(current => current.get(convId) === "browser" ? new Map(current).set(convId, "chat") : current);
    }
    wasOpen.current = { convId, open: browserOpen };
  }, [convId, browserOpen, showTab]);
  /** The Changes tab: for a Claude conversation, where the workspace's folders are known */
  const hasChanges = folders !== undefined && Boolean(conversation);
  let tab = tabs.get(convId) ?? "chat";
  if ((tab === "browser" && !browser) || (tab === "changes" && !hasChanges))
    tab = "chat";

  /** The find bar above the chat: the conversation it is open for, and a number that increases to put the focus in it */
  const [find, setFind] = useState({ convId: "", request: 0 });
  const finding = Boolean(convId) && find.convId === convId;
  const openFind = useCallback(() => setFind(current => ({ convId, request: current.request + 1 })), [convId]);
  const closeFind = useCallback(() => setFind(current => ({ ...current, convId: "" })), []);
  useEffect(closeFind, [convId, closeFind]); //closed when you come back to it
  /* ⌘F (Ctrl+F) opens it where the chat shows. Pressed in the bar's field, the browser opens its own find (the whole
     chat is drawn then, so that finds all of it too) */
  const chatShown = Boolean(convId) && tab === "chat";
  useEffect(() => {
    if (!chatShown)
      return;
    function onKeyDown(event: KeyboardEvent) {
      if (!isFindKey(event) || event.defaultPrevented || document.querySelector("dialog[open]") || (event.target as Element | null)?.closest?.(".find__field"))
        return;
      event.preventDefault();
      openFind();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [chatShown, openFind]);
  const findButton = chatShown && <button className="find-button" aria-pressed={finding} title={`Find in this conversation (${isMac ? "⌘F" : "Ctrl+F"})`} aria-label="Find in this conversation" onClick={finding ? closeFind : openFind}>
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.6" /><path d="M10.5 10.5 14 14" /></svg>
  </button>;

  const chat = conversation && <ChatPane workspaceId={workspaceId} convId={conversation.id} findRequest={finding ? find.request : 0} onFindClose={closeFind} onSuggestion={setSuggestion} onChangeKey={onChangeKey} onContext={onContext} onTasks={setTasks}
    onFork={messageId => void run(async () => onForked(await api.forkConversation({ workspaceId, convId: conversation.id, messageId })))}
    onCancelQueued={messageId => void run(async () => {
      //Claude hasn't read it yet: it goes back in the message box, to change it or send it later
      const { text, images, files } = await api.cancelQueuedMessage({ workspaceId, convId: conversation.id, messageId });
      restoreToDraft({ workspaceId, convId: conversation.id }, text, [...fromPromptImages(images), ...fromPromptFiles(files)]);
    })} />;

  /* The Changes tab: the folders, the commit list and the changed files on the left, the diff of the selected file on
     the right (on a phone: above it). The resizers are remembered (Layout). Only there while it is shown: it fetches
     the changes */
  const selectedFolderRow = folders?.find(f => f.id === selectedFolder);
  const changesView = hasChanges && tab === "changes" && conversation && (
    <Layout key={narrow ? "narrow" : "wide"} id={narrow ? "conversation-changes-narrow" : "conversation-changes-top"} orientation={narrow ? "vertical" : "horizontal"} sizes={narrow ? [45, 55] : [35, 65]}>{[
      <Layout key="list" id="conversation-changes-list" orientation="vertical" sizes={[25, 25, 50]}>{[
        <FolderList key="folders" workspaceId={workspaceId} convId={conversation.id} folders={folders!} selected={selectedFolder} onSelect={onFolderSelect} run={run} />,
        diffFolder
          ? <CommitList key="commits" entries={commitEntries.entries} error={commitEntries.error} selected={shownCommit} onSelect={onCommitSelect} />
          : <div key="commits" className="pane"><div className="empty">{selectedFolderRow ? "This folder isn't a git checkout" : "Select a folder"}</div></div>,
        diffFolder
          ? <ChangedFiles key="files" workspaceId={workspaceId} folder={diffFolder} source={shownCommit} selectedFile={selectedFile} onFileChange={onFileChange} refreshKey={changesRefreshKey} />
          : <div key="files" className="pane" />
      ]}</Layout>,
      <FileDiff key="diff" workspaceId={workspaceId} folder={diffFolder} source={shownCommit} file={diffFolder ? selectedFile : ""} refreshKey={changesRefreshKey} />
    ]}</Layout>
  );

  const closeBrowser = () => run(() => api.closeBrowser({ convId }));
  const tabButton = (key: ConversationTab, label: string, title?: string) => (
    <button role="tab" aria-selected={tab === key} className={tab === key ? "conversation__tab--current" : ""} title={title} onClick={() => showTab(convId, key)}
      onAuxClick={e => key === "browser" && e.button === 1 && closeBrowser()}>{label}</button>
  );
  /* On a phone the tabs don't fit next to each other: one button in the bar above the chat shows the current view
     and opens a menu with all of them. A globe on it tells that a browser is open */
  const [viewMenu, setViewMenu] = useState<MenuPosition | null>(null);
  const closeViewMenu = useCallback(() => setViewMenu(null), []);
  const viewItem = (key: ConversationTab, label: string): MenuItem => ({ label: `${tab === key ? "✓ " : ""}${label}`, action: () => showTab(convId, key) });
  const viewMenuItems: MenuItem[] = [
    viewItem("chat", "Chat"),
    ...hasChanges ? [viewItem("changes", "Changes")] : [],
    ...browser ? ["separator" as const, viewItem("browser", `Browser${browser.title ? `: ${browser.title}` : ""}`), { label: "Close the browser", action: () => void closeBrowser() }] : []
  ];
  const viewMenuButton = viewMenuSlot && conversation && (hasChanges || browser) && createPortal(<>
    {findButton}
    <button className="toolbar__viewbutton" aria-haspopup="menu" aria-expanded={Boolean(viewMenu)} title="Switch between the chat, the changes and the browser" onClick={e => {
      const rect = e.currentTarget.getBoundingClientRect();
      setViewMenu({ x: rect.left, y: rect.bottom + 4 });
    }}>{tab === "chat" ? "Chat" : tab === "changes" ? "Changes" : "Browser"}{browser && tab !== "browser" && <span aria-label=", a browser is open"> 🌐</span>} <span aria-hidden="true">▾</span></button>
    {viewMenu && <ContextMenu items={viewMenuItems} position={viewMenu} onClose={closeViewMenu} />}
  </>, viewMenuSlot);

  const conversationView = hasChanges || browser
    ? <>
      {viewMenuButton}
      <div className="conversation__tabs" role="tablist" hidden={Boolean(viewMenuSlot)}>
        {tabButton("chat", "Chat")}
        {hasChanges && tabButton("changes", "Changes", "The workspace's folders: their commits, changed files and diffs")}
        {browser && <span className={`conversation__tab-group${tab === "browser" ? " conversation__tab--current" : ""}`}>
          {tabButton("browser", `Browser${browser.title ? `: ${browser.title}` : ""}`, browser.url)}
          <button className="conversation__tab-close" title="Close the browser. It keeps its cookies and logins" aria-label="Close the browser" onClick={closeBrowser}>×</button>
        </span>}
        {!viewMenuSlot && findButton}
      </div>
      <div className="conversation__view" hidden={tab !== "chat"}>{chat}</div>
      {changesView && <div className="conversation__view">{changesView}</div>}
      {browser && <div className="conversation__view" hidden={tab !== "browser"}><BrowserPane state={browser} active={tab === "browser"} run={run} /></div>}
    </>
    : chat;

  return (
    <div className="pane">
      {conversation
        ? conversationView
        : <div className="empty">{!workspaceId ? "Select a workspace" : draftId ? "Type the first message of the new conversation below" : "Select a conversation, or type a message to start one"}</div>}
      {conversation && <TaskBar key={conversation.id} tasks={tasks} />}
      {conversation && <BlockerBar conversation={conversation} run={run} />}
      {conversation && <LeftForYouBar conversation={conversation} run={run} />}
      {conversation && <QuestionBar conversation={conversation} run={run} />}
      {conversation?.archived
        ? <div className="pane__bar pane__bar--bottom archived">
          <span>{conversation.workspaceArchived ? "This workspace is archived, and read-only." : "This conversation is archived, and read-only."}</span>
          <button onClick={() => onUnarchive(conversation)}>{conversation.workspaceArchived ? "Unarchive workspace" : "Unarchive"}</button>
        </div>
        : <MessageBox workspaceId={workspaceId} workspaceAccount={workspaceAccount} hasWorkspace={hasWorkspace} conversation={conversation} draftId={draftId} focusRequest={focusRequest}
          handledFocusRequest={handledFocusRequest} suggestion={suggestion} context={context} onNewConversation={onNewConversation} onStarted={onStarted} onArchive={onArchive} run={run} />}
    </div>
  );
}
