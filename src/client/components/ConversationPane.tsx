/* The selected conversation: a chat with the message box below it. With a draft for a new conversation
   selected (or nothing), the message box (MessageBox) starts a new one. While the conversation's browser is open
   (see doc/browser.md), tabs above switch between the chat and the Browser tab: it switches to the Browser tab by
   itself when the browser opens */

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ContextStats, type FolderRow } from "../api.ts";
import type { ConversationItem, Run } from "../conversations.ts";
import { restoreToDraft } from "../drafts.ts";
import { BlockerBar } from "./BlockerBar.tsx";
import { ChatPane } from "./ChatPane.tsx";
import { ChangedFiles } from "./ChangedFiles.tsx";
import { CommitList, shownEntryKey, useCommitEntries } from "./CommitList.tsx";
import { FileDiff } from "./FileDiff.tsx";
import { FolderList } from "./FolderList.tsx";
import { Layout } from "./Layout.tsx";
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
  /** Whether the git changes above a Claude conversation are shown (the toolbar's Changes button) */
  changesShown?: boolean;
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
  run: Run;
}

export function ConversationPane({ workspaceId, workspaceAccount = "", hasWorkspace, changesShown = true, conversation, draftId, focusRequest, onNewConversation, onStarted, onForked, onArchive, onUnarchive, folders, selectedFolder = "", onFolderSelect = () => { }, diffFolder = "", selectedCommit = "", onCommitSelect = () => { }, selectedFile = "", onFileChange = () => { }, changesRefreshKey = "", onChangeKey, run }: ConversationPaneProps) {
  const [suggestion, setSuggestion] = useState("");
  const [context, setContext] = useState<{ stats: ContextStats | null; running: boolean } | null>(null);
  const onContext = useCallback((stats: ContextStats | null, running: boolean) => setContext({ stats, running }), []);
  const handledFocusRequest = useRef(0);
  /** The commit list of the selected git checkout, and the entry shown in it */
  const commitEntries = useCommitEntries(workspaceId, diffFolder, changesRefreshKey);
  const shownCommit = shownEntryKey(commitEntries.entries, selectedCommit);
  const convId = conversation?.id ?? "";
  const browser = useBrowserState(conversation?.id);
  const browserOpen = Boolean(browser);
  /** The tab shown per conversation: the Browser tab's conversations. The chat for the others */
  const [browserTabs, setBrowserTabs] = useState<ReadonlySet<string>>(new Set);
  const showBrowserTab = useCallback((id: string, show: boolean) => setBrowserTabs(tabs => {
    if (tabs.has(id) === show)
      return tabs;
    const changed = new Set(tabs);
    if (show)
      changed.add(id);
    else
      changed.delete(id);
    return changed;
  }), []);
  //Show the Browser tab when the browser opens (Claude's browser_open, while you look), the chat when it closes
  const wasOpen = useRef({ convId, open: browserOpen });
  useEffect(() => {
    if (wasOpen.current.convId === convId && wasOpen.current.open !== browserOpen)
      showBrowserTab(convId, browserOpen);
    wasOpen.current = { convId, open: browserOpen };
  }, [convId, browserOpen, showBrowserTab]);
  const browserShown = Boolean(browser) && browserTabs.has(convId);

  const chat = conversation && <ChatPane workspaceId={workspaceId} convId={conversation.id} onSuggestion={setSuggestion} onChangeKey={onChangeKey} onContext={onContext}
    onFork={messageId => void run(async () => onForked(await api.forkConversation({ workspaceId, convId: conversation.id, messageId })))}
    onCancelQueued={messageId => void run(async () => {
      //Claude hasn't read it yet: it goes back in the message box, to change it or send it later
      const { text, images, files } = await api.cancelQueuedMessage({ workspaceId, convId: conversation.id, messageId });
      restoreToDraft({ workspaceId, convId: conversation.id }, text, [...fromPromptImages(images), ...fromPromptFiles(files)]);
    })} />;

  /* For a Claude conversation, above the chat: the folders, the commit list and the changed files on the left, the diff
     of the selected file on the right. The resizer between this and the chat is remembered (Layout) */
  const selectedFolderRow = folders?.find(f => f.id === selectedFolder);
  const changesSection = folders !== undefined && changesShown && conversation && chat && (
    <Layout id="conversation-changes" orientation="vertical" sizes={[40, 60]}>{[
      <Layout key="top" id="conversation-changes-top" orientation="horizontal" sizes={[35, 65]}>{[
        <Layout key="list" id="conversation-changes-list" orientation="vertical" sizes={[25, 25, 50]}>{[
          <FolderList key="folders" workspaceId={workspaceId} convId={conversation.id} folders={folders} selected={selectedFolder} onSelect={onFolderSelect} run={run} />,
          diffFolder
            ? <CommitList key="commits" entries={commitEntries.entries} error={commitEntries.error} selected={shownCommit} onSelect={onCommitSelect} />
            : <div key="commits" className="pane"><div className="empty">{selectedFolderRow ? "This folder isn't a git checkout" : "Select a folder"}</div></div>,
          diffFolder
            ? <ChangedFiles key="files" workspaceId={workspaceId} folder={diffFolder} source={shownCommit} selectedFile={selectedFile} onFileChange={onFileChange} refreshKey={changesRefreshKey} />
            : <div key="files" className="pane" />
        ]}</Layout>,
        <FileDiff key="diff" workspaceId={workspaceId} folder={diffFolder} source={shownCommit} file={diffFolder ? selectedFile : ""} refreshKey={changesRefreshKey} />
      ]}</Layout>,
      <div key="chat" className="pane">{chat}</div>
    ]}</Layout>
  );

  const conversationView = browser
    ? <>
      <div className="conversation__tabs" role="tablist">
        <button role="tab" aria-selected={!browserShown} className={browserShown ? "" : "conversation__tab--current"} onClick={() => showBrowserTab(convId, false)}>Chat</button>
        <button role="tab" aria-selected={browserShown} className={browserShown ? "conversation__tab--current" : ""} title={browser.url} onClick={() => showBrowserTab(convId, true)}>
          Browser{browser.title ? `: ${browser.title}` : ""}
        </button>
      </div>
      <div className="conversation__view" hidden={browserShown}>{changesSection || chat}</div>
      <div className="conversation__view" hidden={!browserShown}><BrowserPane state={browser} active={browserShown} run={run} /></div>
    </>
    : changesSection || chat;

  return (
    <div className="pane">
      {conversation
        ? conversationView
        : <div className="empty">{!workspaceId ? "Select a workspace" : draftId ? "Type the first message of the new conversation below" : "Select a conversation, or type a message to start one"}</div>}
      {conversation && <BlockerBar conversation={conversation} run={run} />}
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
