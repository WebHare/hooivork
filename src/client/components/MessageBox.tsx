/* The message box below the selected conversation (or, without one, the box that starts a new conversation): Attach,
   the text and Send in one box, and a status line below it with the permission mode and model, the context meter and
   the usage meter (see "The message box" in doc/ui.md). It keeps the drafts of the message
   box (drafts.ts) and the permission mode and model for new conversations. Above it, the messages from other
   conversations that wait in the conversation or draft (InboxBar), and the ones you attached are chips in it.

   It is a component of its own so that typing only rerenders the message box: its draft is its state, and
   rerendering the whole ConversationPane on each key (the chat, the diff) made typing lag */

import { useEffect, useRef, useState, type RefObject } from "react";
import { api } from "../api.ts";
import { useAutoGrow } from "../autogrow.ts";
import type { ConversationItem, Run } from "../conversations.ts";
import { removeDraftFile, restoreToDraft, useDraft, whenDraftsSaved, writeDraft } from "../drafts.ts";
import { clientCommands } from "virtual:hooivork-commands";
import { matchCommand } from "../../shared/commands.ts";
import { lastUsed } from "../../shared/settings.ts";
import { useSettings } from "../settings.ts";
import { useStoredState } from "../storedstate.ts";
import { ModelSelect, PermissionModeSelect, validDefaults, type NewConversationDefaults } from "./ConversationDialog.tsx";
import { PromptInput, toPromptFiles, toPromptImages, type AttachedMessage } from "./PromptInput.tsx";
import { describeSendKey, isSendKey } from "./SettingsDialog.tsx";
import { UsageMeter } from "./UsageMeter.tsx";
import { ContextMeter } from "./ContextMeter.tsx";
import { CacheExpiredOverlay, useCacheExpiredOverlay } from "./CacheExpiredOverlay.tsx";
import { CommandMenu, useCommandMenu } from "./CommandMenu.tsx";
import type { ContextStats, InboxMessage } from "../api.ts";
import { useInbox } from "../inbox.ts";
import { InboxBar } from "./InboxBar.tsx";
import { useStableCallback } from "../stablecallback.ts";
import { offerNotificationsOnce } from "../notifications.ts";
import { useNarrowScreen } from "../narrow.ts";

export function MessageBox({ workspaceId, workspaceAccount, hasWorkspace, conversation, draftId, focusRequest, handledFocusRequest, suggestion, context = null, onNewConversation, onStarted, onArchive, run }: {
  /** The workspace, "" if none is selected */
  workspaceId: string;
  /** The id of the workspace's Claude account ("" for the default one): new conversations run with it */
  workspaceAccount: string;
  /** The workspace exists (it is in the list): without it the message box is disabled */
  hasWorkspace: boolean;
  /** The selected conversation, if any (a draft for a new conversation isn't one) */
  conversation: ConversationItem | undefined;
  /** The id of the selected draft for a new conversation, "" if none is selected */
  draftId: string;
  /** Increase to put the focus in the message box */
  focusRequest: number;
  /** The last focusRequest that was handled, kept by the parent: the message box goes away for an archived
      conversation, and coming back must not take the focus for a request that was handled before */
  handledFocusRequest: RefObject<number>;
  /** The selected conversation's context and prompt cache, for the context meter (see ChatPane's onContext) */
  context?: { stats: ContextStats | null; running: boolean } | null;
  /** Claude Code's guess at what you'll send next in the selected conversation, "" if none */
  suggestion: string;
  /** You started typing without a selected conversation or draft: add a draft for a new conversation and select
      it. Returns its id */
  onNewConversation: () => string;
  /** A new conversation was started from the message box */
  onStarted: (convId: string) => void;
  /** Archive the selected conversation (from the overlay that covers the message box once its prompt cache expired) */
  onArchive: (c: ConversationItem) => void;
  run: Run;
}) {
  const settings = useSettings();
  /** The permission mode and model for new conversations, per the settings newConversationPermissionMode and
      newConversationModel: with "Last used" the one last chosen in the footer below the message box while no
      conversation was selected (remembered in this browser), otherwise the one of the setting. A choice in the footer
      then only applies to the next conversation you start (oneOff), so a costly choice isn't kept by accident */
  const [storedPermissionMode, setStoredPermissionMode] = useStoredState("newConversation.permissionMode", "");
  const [storedModel, setStoredModel] = useStoredState("newConversation.model", "");
  const [oneOff, setOneOff] = useState<Partial<NewConversationDefaults>>({});
  const fixedPermissionMode = settings.newConversationPermissionMode !== lastUsed;
  const fixedModel = settings.newConversationModel !== lastUsed;
  useEffect(() => setOneOff({}), [settings.newConversationPermissionMode, settings.newConversationModel]);
  const newConversationDefaults = validDefaults({
    permissionMode: fixedPermissionMode ? oneOff.permissionMode ?? settings.newConversationPermissionMode : storedPermissionMode,
    model: fixedModel ? oneOff.model ?? settings.newConversationModel : storedModel
  });
  const setNewConversationDefaults = (change: Partial<NewConversationDefaults>) => {
    if (change.permissionMode !== undefined && !fixedPermissionMode)
      setStoredPermissionMode(change.permissionMode);
    if (change.model !== undefined && !fixedModel)
      setStoredModel(change.model);
    setOneOff(current => ({
      ...current,
      ...change.permissionMode !== undefined && fixedPermissionMode && { permissionMode: change.permissionMode },
      ...change.model !== undefined && fixedModel && { model: change.model }
    }));
  };
  /** What you typed in the message box, with the images and other files pasted or dropped into it: each conversation has its own,
      and so has each draft for a new conversation (see drafts.ts) */
  const draft = useDraft(workspaceId, conversation?.id ?? draftId);
  const { text: message, attachments } = draft;
  /** The files Claude attached to the selected draft for a new conversation */
  const files = !conversation && draftId ? draft.files ?? [] : [];
  useAutoGrow(draft.textareaRef, message);
  /** The prompt cache of the selected Claude conversation expired: an overlay covers the message box until you
      dismiss it (CacheExpiredOverlay.tsx) */
  const cacheExpired = useCacheExpiredOverlay(conversation?.id ?? "", conversation ? context : null);
  const overlayButton = useRef<HTMLButtonElement>(null);
  /** The hidden file input of the message box, opened by the Attach button in the footer */
  const fileInput = useRef<HTMLInputElement>(null);
  /** The messages from other conversations that wait in the selected conversation or draft: cards above the message
      box, or chips in it when you attached them (they go along with the message) */
  const inbox = useInbox(workspaceId);
  const inboxTarget = conversation?.id ?? draftId;
  const waiting = inboxTarget ? inbox.filter(message => message.target === inboxTarget) : [];
  const cards = waiting.filter(message => !message.attached);
  const attachedMessages = waiting.filter(message => message.attached);
  const chips: AttachedMessage[] = attachedMessages.map(message => ({
    id: message.id,
    label: `Message from ${message.from.name || "another conversation"}${message.editedText !== null ? " (edited)" : ""}`,
    title: message.editedText ?? message.text
  }));

  useEffect(() => {
    if (!focusRequest || focusRequest === handledFocusRequest.current)
      return;
    //Also after the event that got here is handled: a closing context menu gives the focus back to its list. Only
    //then it counts as handled (StrictMode runs this twice, the first time cancelling the timer)
    const focus = () => (cacheExpired.covered ? overlayButton : draft.textareaRef).current?.focus();
    focus();
    const timer = setTimeout(() => {
      handledFocusRequest.current = focusRequest;
      focus();
    });
    return () => clearTimeout(timer);
  }, [focusRequest]); //only when asked

  /** The drafts (`workspaceId/convId`) whose message is being sent: until the backend has queued it (or refused it), Send
      and the send key do nothing for that draft, so a slow backend doesn't get the same message twice. A ref, so a
      second key press before the rerender is also stopped; the state rerenders Send */
  const sendingRef = useRef(new Set<string>());
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const draftKey = `${workspaceId}/${conversation?.id ?? draftId}`;
  const isSending = sending.has(draftKey);

  /** Send the message to the selected conversation. Without one, it starts a new conversation */
  const sendMessage = () => {
    //Before run(): the browser only asks for permission from within the click or key press
    if (workspaceId && (message.trim() || attachments.length || files.length || attachedMessages.length))
      offerNotificationsOnce();
    return sendTheMessage();
  };
  const sendTheMessage = () => run(async () => {
    if ((!message.trim() && !attachments.length && !files.length && !attachedMessages.length) || !workspaceId || sendingRef.current.has(draftKey))
      return;
    const key = draftKey;
    sendingRef.current.add(key);
    setSending(new Set(sendingRef.current));
    try {
      await deliverMessage();
    } finally {
      sendingRef.current.delete(key);
      setSending(new Set(sendingRef.current));
    }
  });

  const deliverMessage = async () => {
    const sent = { workspaceId, convId: conversation?.id ?? draftId };
    //One of Hooivork's commands that runs in the browser (eg. /restart, see hooivork.yaml): instead of sending it.
    //Not with attachments: then it goes to Claude
    const command = attachments.length || files.length || attachedMessages.length ? null : matchCommand(clientCommands.map(c => ({ ...c.definition, run: c.run })), message);
    if (command) {
      await command.command.run({
        args: command.args,
        workspaceId,
        ...conversation && { convId: conversation.id },
        clearDraft: async () => {
          draft.clear(sent);
          await whenDraftsSaved();
        }
      });
      return;
    }
    const images = toPromptImages(attachments);
    const sentFiles = toPromptFiles(attachments);
    const inboxIds = attachedMessages.map(attached => attached.id);
    if (conversation) {
      //Empty the message box right away, so you see that it is sent, also when the backend is busy. Refused or
      //unreachable: the message comes back, above what you typed meanwhile
      draft.clear(sent);
      try {
        await api.sendMessage({ workspaceId, convId: conversation.id, text: message, images, files: sentFiles, inboxIds });
      } catch (e) {
        restoreToDraft(sent, message, attachments, "above");
        throw e;
      }
    } else {
      const newConvId = await api.startConversation({ workspaceId, prompt: message, images, files: sentFiles, ...newConversationDefaults, ...draftId && { draftId, inboxIds } });
      setOneOff({});
      draft.clear(sent);
      onStarted(newConvId);
    }
  };

  const canSend = Boolean(workspaceId) && (conversation ? conversation.canSend : true) && !cacheExpired.covered && !isSending;
  /** Send now on a message's card sends it right away only when that can't cut in on anything: the message box is
      empty and no turn runs. Otherwise it attaches it */
  const canSendNow = canSend && !message.trim() && !attachments.length && !files.length && !attachedMessages.length && !conversation?.canStop;
  const sendNow = useStableCallback((incoming: InboxMessage) => void run(async () => {
    const ids = { workspaceId, messageId: incoming.id };
    if (!canSendNow)
      return await api.setInboxMessageAttached({ ...ids, attached: true });
    if (conversation)
      await api.sendMessage({ workspaceId, convId: conversation.id, text: "", inboxIds: [incoming.id] });
    else if (draftId) {
      const newConvId = await api.startConversation({ workspaceId, prompt: "", ...newConversationDefaults, draftId, inboxIds: [incoming.id] });
      setOneOff({});
      draft.clear({ workspaceId, convId: draftId });
      onStarted(newConvId);
    }
  }));

  /* The footer below the message box: the selected Claude conversation's permission mode and model, which change it
     right away, or without a selected conversation the defaults for new conversations */
  const claudeConversation = conversation ?? null;
  const footerSettings = claudeConversation ?? newConversationDefaults;
  const changeFooterSetting = (change: Partial<NewConversationDefaults>) => {
    if (claudeConversation)
      void run(() => api.updateConversation({ workspaceId: claudeConversation.workspaceId, convId: claudeConversation.id, ...change }));
    else
      setNewConversationDefaults(change);
  };
  const shownSuggestion = conversation && canSend ? suggestion : "";
  /** The menu of slash commands while the message is "/" and the start of a name (CommandMenu.tsx) */
  const commandMenu = useCommandMenu({ workspaceId, convId: conversation?.id ?? "", message, enabled: hasWorkspace && !cacheExpired.covered, insert: text => {
    draft.setText(text);
    draft.textareaRef.current?.focus();
  } });

  const narrow = useNarrowScreen();
  const nothingToSend = !message.trim() && !attachments.length && !files.length && !attachedMessages.length;

  return (<>
    <InboxBar workspaceId={workspaceId} messages={cards} canSendNow={canSendNow} onSendNow={sendNow} run={run} />
    <div className="pane__bar pane__bar--bottom">
      {/* The message box: Attach, the text (it starts at one line and grows with what you type) and Send */}
      <div className="message__box">
        <button className="message__attach" title="Attach files" aria-label="Attach files" disabled={!hasWorkspace || cacheExpired.covered} onClick={() => fileInput.current?.click()}>📎</button>
        <div className="message__input">
          <div className="message__covered" inert={cacheExpired.covered}>
            <CommandMenu menu={commandMenu} />
            <PromptInput className="message" rows={1} value={message} disabled={!hasWorkspace}
              placeholder={!hasWorkspace ? "Select a workspace first" : shownSuggestion ? `${shownSuggestion}  (Tab to accept)` : narrow ? "Message Claude…" : `Message Claude… (${describeSendKey(settings.sendKey)}, paste, drop or 📎 attach files, / for commands)`}
              textareaRef={draft.textareaRef} onChange={text => {
                //Typing with nothing selected starts a new conversation: it gets a draft of its own, with a row
                if (!conversation && !draftId && text)
                  writeDraft({ workspaceId, convId: onNewConversation() }, { text, selectionStart: text.length, selectionEnd: text.length, selectionDirection: "none" });
                else
                  draft.onChange(text);
              }} onSelect={draft.onSelect}
              fileInputRef={fileInput} files={files} onRemoveFile={file => void run(() => removeDraftFile({ workspaceId, convId: draftId }, file.name))}
              messages={chips} onRemoveMessage={chip => void run(() => api.setInboxMessageAttached({ workspaceId, messageId: chip.id, attached: false }))}
              attachments={attachments} onAttachmentsChange={update => {
                if (!conversation && !draftId)
                  writeDraft({ workspaceId, convId: onNewConversation() }, { attachments: update([]) });
                else
                  draft.setAttachments(update);
              }}
              onKeyDown={e => {
                if (commandMenu.onKeyDown(e))
                  return;
                if (e.key === "Tab" && !e.shiftKey && !message && shownSuggestion) {
                  e.preventDefault();
                  draft.setText(shownSuggestion);
                  return;
                }
                //Escape stops a running turn, as in Claude Code. Otherwise it does nothing here
                if (e.key === "Escape" && conversation?.canStop) {
                  e.preventDefault();
                  void run(() => api.stopConversation({ workspaceId: conversation.workspaceId, convId: conversation.id }));
                  return;
                }
                if (isSendKey(settings.sendKey, e)) {
                  e.preventDefault();
                  if (canSend)
                    void sendMessage();
                }
              }} />
          </div>
          {cacheExpired.covered && <CacheExpiredOverlay expiredMs={cacheExpired.expiredMs} contextTokens={cacheExpired.contextTokens}
            buttonRef={overlayButton} onDismiss={() => {
              cacheExpired.dismiss();
              setTimeout(() => draft.textareaRef.current?.focus()); //once the message box is no longer inert
            }} onResumeAfterSummary={() => run(async () => {
              //Leaves what you typed in the message box: it's for after the summary
              if (conversation)
                await api.sendMessage({ workspaceId, convId: conversation.id, text: "/resume-after-summary", images: [], files: [] });
            })} onArchive={conversation?.canArchive ? () => onArchive(conversation) : null} />}
        </div>
        <button className="primary message__send" title="Send" aria-label="Send" disabled={!canSend || nothingToSend} onClick={() => void sendMessage()}>↑</button>
      </div>
      {/* The status line: the permission mode and model as text that opens their pulldown, and the meters */}
      <div className="message__footer">
        <PermissionModeSelect plain value={footerSettings.permissionMode} onChange={permissionMode => changeFooterSetting({ permissionMode })} />
        <span aria-hidden="true">·</span>
        <ModelSelect plain value={footerSettings.model} onChange={model => changeFooterSetting({ model })} />
        {!conversation && <span className="hint message__newhint">for new conversations</span>}
        {claudeConversation && context && <ContextMeter context={context.stats} running={context.running} />}
        {/* The account the conversation runs with, or a new one would */}
        <UsageMeter account={claudeConversation ? claudeConversation.account : workspaceAccount} />
      </div>
    </div>
  </>);
}
