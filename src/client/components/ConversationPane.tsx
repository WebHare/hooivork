/* The selected conversation: a terminal, or a chat with the message box below it. With a draft for a new conversation
   selected (or nothing), the message box starts a new one. It keeps the drafts of the message box (drafts.ts) and the permission mode and model
   for new conversations */

import { useEffect, useState } from "react";
import { api, type FolderRow } from "../api.ts";
import type { ConversationItem, Run } from "../conversations.ts";
import { removeDraftFile, restoreToDraft, useDraft, writeDraft } from "../drafts.ts";
import { useSettings } from "../settings.ts";
import { useStoredState } from "../storedstate.ts";
import { BlockerBar } from "./BlockerBar.tsx";
import { ChatPane } from "./ChatPane.tsx";
import { ChangedFiles } from "./ChangedFiles.tsx";
import { CommitList, shownEntryKey, useCommitEntries } from "./CommitList.tsx";
import { FileDiff } from "./FileDiff.tsx";
import { FolderList } from "./FolderList.tsx";
import { Layout } from "./Layout.tsx";
import { ModelSelect, PermissionModeSelect, validDefaults, type NewConversationDefaults } from "./ConversationDialog.tsx";
import { fromPromptImages, PromptInput, toPromptImages } from "./PromptInput.tsx";
import { describeSendKey, isSendKey } from "./SettingsDialog.tsx";
import { TerminalPane } from "./TerminalPane.tsx";
import { UsageMeter } from "./UsageMeter.tsx";

export interface ConversationPaneProps {
  /** The workspace, "" if none is selected */
  taskId: string;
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

export function ConversationPane({ taskId, hasWorkspace, changesShown = true, conversation, draftId, focusRequest, onNewConversation, onStarted, onForked, onUnarchive, folders, selectedFolder = "", onFolderSelect = () => { }, diffFolder = "", selectedCommit = "", onCommitSelect = () => { }, selectedFile = "", onFileChange = () => { }, changesRefreshKey = "", onChangeKey, run }: ConversationPaneProps) {
  const settings = useSettings();
  const [suggestion, setSuggestion] = useState("");
  /** The permission mode and model for new conversations: the ones you last started a conversation with, or chose in
      the footer below the message box while no conversation was selected */
  const [storedPermissionMode, setStoredPermissionMode] = useStoredState("newConversation.permissionMode", "");
  const [storedModel, setStoredModel] = useStoredState("newConversation.model", "");
  const newConversationDefaults = validDefaults({ permissionMode: storedPermissionMode, model: storedModel });
  const setNewConversationDefaults = ({ permissionMode, model }: NewConversationDefaults) => {
    setStoredPermissionMode(permissionMode);
    setStoredModel(model);
  };
  /** What you typed in the message box, with the images pasted or dropped into it: each conversation has its own,
      and so has each draft for a new conversation (see drafts.ts) */
  const draft = useDraft(taskId, conversation?.id ?? draftId);
  const { text: message, attachments } = draft;
  /** The files Claude attached to the selected draft for a new conversation */
  const files = !conversation && draftId ? draft.files ?? [] : [];
  /** The commit list of the selected git checkout, and the entry shown in it */
  const commitEntries = useCommitEntries(taskId, diffFolder, changesRefreshKey);
  const shownCommit = shownEntryKey(commitEntries.entries, selectedCommit);

  useEffect(() => {
    if (!focusRequest)
      return;
    //Also after the event that got here is handled: a closing context menu gives the focus back to its list
    const focus = () => draft.textareaRef.current?.focus();
    focus();
    const timer = setTimeout(focus);
    return () => clearTimeout(timer);
  }, [focusRequest]); //only when asked

  /** Send the message to the selected conversation. Without one, it starts a new conversation */
  const sendMessage = () => run(async () => {
    if ((!message.trim() && !attachments.length && !files.length) || !taskId)
      return;
    const images = toPromptImages(attachments);
    const sent = { taskId, convId: conversation?.id ?? draftId };
    if (conversation) {
      await api.sendMessage({ taskId, convId: conversation.id, text: message, images });
      draft.clear(sent);
    } else {
      const newConvId = await api.startConversation({ taskId, prompt: message, images, ...newConversationDefaults, ...draftId && { draftId } });
      draft.clear(sent);
      onStarted(newConvId);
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

  if (conversation?.type === "terminal")
    return <div className="pane"><TerminalPane taskId={taskId} convId={conversation.id} archived={Boolean(conversation.archived)} /></div>;

  const chat = conversation && <ChatPane taskId={taskId} convId={conversation.id} onSuggestion={setSuggestion} onChangeKey={onChangeKey}
    onFork={messageId => void run(async () => onForked(await api.forkConversation({ taskId, convId: conversation.id, messageId })))}
    onCancelQueued={messageId => void run(async () => {
      //Claude hasn't read it yet: it goes back in the message box, to change it or send it later
      const { text, images } = await api.cancelQueuedMessage({ taskId, convId: conversation.id, messageId });
      restoreToDraft({ taskId, convId: conversation.id }, text, fromPromptImages(images));
    })} />;

  /* For a Claude conversation, above the chat: the folders, the commit list and the changed files on the left, the diff
     of the selected file on the right. The resizer between this and the chat is remembered (Layout) */
  const selectedFolderRow = folders?.find(f => f.id === selectedFolder);
  const changesSection = folders !== undefined && changesShown && conversation?.type === "claude" && chat && (
    <Layout id="conversation-changes" orientation="vertical" sizes={[40, 60]}>{[
      <Layout key="top" id="conversation-changes-top" orientation="horizontal" sizes={[35, 65]}>{[
        <Layout key="list" id="conversation-changes-list" orientation="vertical" sizes={[25, 25, 50]}>{[
          <FolderList key="folders" taskId={taskId} folders={folders} selected={selectedFolder} onSelect={onFolderSelect} />,
          diffFolder
            ? <CommitList key="commits" entries={commitEntries.entries} error={commitEntries.error} selected={shownCommit} onSelect={onCommitSelect} />
            : <div key="commits" className="pane"><div className="empty">{selectedFolderRow ? "This folder isn't a git checkout" : "Select a folder"}</div></div>,
          diffFolder
            ? <ChangedFiles key="files" taskId={taskId} folder={diffFolder} source={shownCommit} selectedFile={selectedFile} onFileChange={onFileChange} refreshKey={changesRefreshKey} />
            : <div key="files" className="pane" />
        ]}</Layout>,
        <FileDiff key="diff" taskId={taskId} folder={diffFolder} source={shownCommit} file={diffFolder ? selectedFile : ""} refreshKey={changesRefreshKey} />
      ]}</Layout>,
      <div key="chat" className="pane">{chat}</div>
    ]}</Layout>
  );

  return (
    <div className="pane">
      {conversation
        ? changesSection || chat
        : <div className="empty">{!taskId ? "Select a workspace" : draftId ? "Type the first message of the new conversation below" : "Select a conversation, or type a message to start one"}</div>}
      {conversation && <BlockerBar conversation={conversation} run={run} />}
      {conversation?.archived
        ? <div className="pane__bar pane__bar--bottom archived">
          <span>This conversation is archived, and read-only.</span>
          <button onClick={() => onUnarchive(conversation)}>Unarchive</button>
        </div>
        : <div className="pane__bar pane__bar--bottom">
          <PromptInput className="message" rows={4} value={message} disabled={!hasWorkspace}
            placeholder={!hasWorkspace ? "Select a workspace first" : shownSuggestion ? `${shownSuggestion}  (Tab to accept)` : `Message Claude… (${describeSendKey(settings.sendKey)}, paste or drop images${conversation ? ", /blocked <what> when it has to wait" : ""})`}
            textareaRef={draft.textareaRef} onChange={text => {
              //Typing with nothing selected starts a new conversation: it gets a draft of its own, with a row
              if (!conversation && !draftId && text)
                writeDraft({ taskId, convId: onNewConversation() }, { text, selectionStart: text.length, selectionEnd: text.length, selectionDirection: "none" });
              else
                draft.onChange(text);
            }} onSelect={draft.onSelect}
            files={files} onRemoveFile={file => void run(() => removeDraftFile({ taskId, convId: draftId }, file.name))}
            attachments={attachments} onAttachmentsChange={update => {
              if (!conversation && !draftId)
                writeDraft({ taskId, convId: onNewConversation() }, { attachments: update([]) });
              else
                draft.setAttachments(update);
            }}
            onKeyDown={e => {
              if (e.key === "Tab" && !e.shiftKey && !message && shownSuggestion) {
                e.preventDefault();
                draft.setText(shownSuggestion);
                return;
              }
              //Escape stops a running turn, as in Claude Code. Otherwise it does nothing here
              if (e.key === "Escape" && conversation?.canStop) {
                e.preventDefault();
                void run(() => api.stopConversation({ taskId: conversation.taskId, convId: conversation.id }));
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
            <button className="primary message__send" disabled={!canSend || (!message.trim() && !attachments.length && !files.length)} onClick={() => void sendMessage()}>Send</button>
          </div>
        </div>}
    </div>
  );
}
