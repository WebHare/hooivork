/* The messages from other conversations that wait in the selected conversation (or draft for a new one), as cards
   above its message box (see "Messages between conversations" in doc/conversations.md). Nothing here ever touches
   the message box: you edit a message in its card, Attach turns it into a chip in the message box (it goes along
   with your next message), Send now sends it on its own, but only when the message box is empty and no turn runs
   (otherwise it attaches it), and Dismiss drops it */

import { memo, useState } from "react";
import { api, type InboxMessage } from "../api.ts";
import type { Run } from "../conversations.ts";
import { formatDate } from "../conversations.ts";
import { openConversationLink } from "../links.ts";
import { conversationHash } from "../../shared/links.ts";

/** The first line of a text, short */
function preview(text: string) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

/** The link to the conversation a message comes from */
export function SourceLink({ message }: { message: InboxMessage }) {
  const link = { workspaceId: message.from.workspaceId, convId: message.from.convId };
  return <a href={conversationHash(link)} title="Open the conversation it comes from" onClick={event => {
    event.preventDefault();
    openConversationLink(link);
  }}>{message.from.name || "another conversation"}</a>;
}

function InboxCard({ workspaceId, message, canSendNow, onSendNow, run }: { workspaceId: string; message: InboxMessage; canSendNow: boolean; onSendNow: (message: InboxMessage) => void; run: Run }) {
  const [open, setOpen] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [showNewer, setShowNewer] = useState(false);
  /** The text in the card's editor while you edit, null when you don't */
  const [draft, setDraft] = useState<string | null>(null);
  const ids = { workspaceId, messageId: message.id };
  const current = message.editedText ?? message.text;
  //Also after a reload while you edited: the editor opens again, with the last saved version
  const editing = draft !== null || message.editing;
  const editorText = draft ?? current;
  const edited = message.editedText !== null;

  const startEditing = () => {
    setDraft(current);
    setOpen(true);
    void run(() => api.setInboxMessageEditing({ ...ids, editing: true }));
  };
  const stopEditing = () => {
    setDraft(null);
    void run(() => api.setInboxMessageEditing({ ...ids, editing: false }));
  };
  const save = () => void run(async () => {
    await api.editInboxMessage({ ...ids, text: editorText });
    setDraft(null);
  });

  return (
    <div className="inbox-card">
      <div className="inbox-card__head">
        <button type="button" className="inbox-card__toggle" aria-expanded={open} title={open ? "Fold" : "Unfold"} onClick={() => setOpen(!open)}>{open ? "▾" : "▸"}</button>
        <div className="inbox-card__title">
          <span className="inbox-card__label">Message from</span> <SourceLink message={message} />
          {edited && <span className="hint"> · edited by you</span>}
          <span className="hint"> · {formatDate(message.received)}</span>
          {!open && <div className="inbox-card__preview" onClick={() => setOpen(true)}>{preview(current)}</div>}
        </div>
        {!editing && <div className="buttons">
          <button onClick={startEditing} title="Change the message before it goes along: in this card, not in the message box">Edit</button>
          <button onClick={() => void run(() => api.setInboxMessageAttached({ ...ids, attached: true }))} title="It goes along with your next message, as a chip in the message box. What you typed stays as it is">Attach</button>
          <button className="primary" onClick={() => onSendNow(message)}
            title={canSendNow ? "Send it to Claude now, on its own" : "The message box isn't empty or Claude is working: it is attached to your next message instead"}>Send now</button>
          <button onClick={() => void run(() => api.dismissInboxMessage(ids))} title="Drop it: it doesn't go to Claude">Dismiss</button>
        </div>}
      </div>
      {message.newer && <div className="inbox-card__newer">
        <span className="inbox-card__label">A newer version arrived</span> <span className="hint">{formatDate(message.newer.received)}</span>
        <button type="button" className="link" onClick={() => setShowNewer(!showNewer)}>{showNewer ? "Hide it" : "Show it"}</button>
        <div className="buttons">
          <button onClick={() => void run(() => api.resolveNewerInboxMessage({ ...ids, take: false }))} title="Keep your version, drop the newer one">Keep mine</button>
          <button onClick={() => void run(async () => {
            if (editing)
              setDraft(null);
            await api.resolveNewerInboxMessage({ ...ids, take: true });
          })} title="Take the newer one instead of your version">Take new</button>
        </div>
        {showNewer && <div className="inbox-card__text">{message.newer.text}</div>}
      </div>}
      {open && !editing && <div className="inbox-card__text">{showOriginal ? message.text : current}</div>}
      {open && editing && <div className="inbox-card__editor">
        <textarea value={editorText} rows={Math.min(16, Math.max(4, editorText.split("\n").length + 1))} autoFocus onChange={event => setDraft(event.target.value)} />
        <div className="buttons">
          <button className="primary" onClick={save}>Save</button>
          <button onClick={stopEditing}>Cancel</button>
        </div>
      </div>}
      {open && (edited || message.files.length > 0) && <div className="inbox-card__foot">
        {message.files.length > 0 && <span className="hint">📎 {message.files.map(file => file.name).join(", ")}</span>}
        {edited && !editing && <button type="button" className="link" onClick={() => setShowOriginal(!showOriginal)}>{showOriginal ? "Show your version" : "Show original"}</button>}
        {edited && !editing && <button type="button" className="link" onClick={() => void run(() => api.editInboxMessage({ ...ids, text: null }))}>Back to the original</button>}
      </div>}
    </div>
  );
}

export const InboxBar = memo(function InboxBar({ workspaceId, messages, canSendNow, onSendNow, run }: {
  workspaceId: string;
  /** The messages that wait as cards: not the attached ones */
  messages: InboxMessage[];
  /** The message box is empty and no turn runs: Send now sends right away */
  canSendNow: boolean;
  onSendNow: (message: InboxMessage) => void;
  run: Run;
}) {
  if (!messages.length)
    return null;
  return (
    <div className="pane__bar inbox">
      {messages.map(message => <InboxCard key={message.id} workspaceId={workspaceId} message={message} canSendNow={canSendNow} onSendNow={onSendNow} run={run} />)}
    </div>
  );
});
