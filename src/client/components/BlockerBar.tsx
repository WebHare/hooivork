/* The blockers of the selected conversation, above its message box: what it waits for (see "Blockers" in
   doc/conversations.md). A proposal from Claude can be accepted or rejected, a blocker that is checked can be checked
   now, a resolved one continues the conversation, but only when you say so. Details… opens a blocker's properties and
   the history of its checks (BlockerDialog) */

import { useState } from "react";
import { api } from "../api.ts";
import { formatDate, type ConversationItem, type Run } from "../conversations.ts";
import { restoreToDraft } from "../drafts.ts";
import { BlockerDialog } from "./BlockerDialog.tsx";

export type BlockerRow = ConversationItem["blockers"][number];

const outcomeLabels: Record<string, string> = {
  resolved: "resolved",
  blocked: "still blocked",
  unknown: "couldn't find out",
  error: "failed"
};

export function describeOutcome(outcome: string) {
  return outcomeLabels[outcome] ?? outcome;
}

/** One line about where a blocker is: when it's checked next, how often it was, what the last check found */
function describeProgress(blocker: BlockerRow) {
  if (blocker.checking)
    return "Checking…";
  const parts: string[] = [];
  if (blocker.state === "active")
    parts.push(blocker.kind === "time" ? `until ${formatDate(blocker.nextCheck)}` : `next check ${formatDate(blocker.nextCheck)}`);
  if (blocker.checks)
    parts.push(`${blocker.checks === 1 ? "1 check" : `${blocker.checks} checks`}`);
  if (blocker.lastOutcome && blocker.state === "active")
    parts.push(`last: ${describeOutcome(blocker.lastOutcome)}`);
  return parts.join(" · ");
}

export function BlockerBar({ conversation, run }: { conversation: ConversationItem; run: Run }) {
  const [details, setDetails] = useState("");
  const [showEarlier, setShowEarlier] = useState(false);
  const { workspaceId, id: convId } = conversation;
  const open = conversation.blockers.filter(b => !b.handled);
  const earlier = conversation.blockers.filter(b => b.handled);
  if (!conversation.blockers.length)
    return null;
  const ids = { workspaceId, convId };
  const readOnly = Boolean(conversation.archived);

  function renderBlocker(blocker: BlockerRow) {
    const blockerIds = { ...ids, blockerId: blocker.id };
    const detailsButton = <button onClick={() => setDetails(blocker.id)}>Details…</button>;
    let title: string;
    let buttons;
    if (blocker.handled) {
      title = blocker.state === "resolved" ? "Was resolved" : "Stopped";
      buttons = detailsButton;
    } else if (blocker.state === "proposed") {
      title = "Claude proposes the blocker";
      buttons = <>
        <button className="primary" disabled={readOnly} onClick={() => void run(() => api.acceptBlocker(blockerIds))}>Accept</button>
        <button onClick={() => void run(() => api.removeBlocker(blockerIds))}>Reject</button>
        {detailsButton}
      </>;
    } else if (blocker.state === "active") {
      title = "Blocked";
      buttons = <>
        {blocker.kind === "check" && <button disabled={blocker.checking || readOnly} onClick={() => void run(() => api.checkBlockerNow(blockerIds))}>Check now</button>}
        {detailsButton}
        <button onClick={() => void run(() => api.removeBlocker(blockerIds))}>Remove</button>
      </>;
    } else if (blocker.state === "resolved") {
      title = "Unblocked";
      buttons = <>
        <button className="primary" disabled={readOnly || !conversation.canSend} title="Send the message below to Claude"
          onClick={() => void run(() => api.sendMessage({ workspaceId, convId, text: blocker.continueMessage }))}>Continue</button>
        <button disabled={readOnly} title="Put the message in the message box, to change it before you send it"
          onClick={() => restoreToDraft(ids, blocker.continueMessage, [])}>Edit message</button>
        <button disabled={!conversation.canDismiss} title="Don't continue: the blocker is over" onClick={() => void run(() => api.dismissConversation(ids))}>Dismiss</button>
        {detailsButton}
      </>;
    } else {
      title = `Stopped after ${blocker.checksSinceStart} checks`;
      buttons = <>
        <button disabled={readOnly} onClick={() => void run(() => api.resumeBlocker(blockerIds))}>Resume checks</button>
        {detailsButton}
        <button onClick={() => void run(() => api.removeBlocker(blockerIds))}>Remove</button>
      </>;
    }
    const progress = describeProgress(blocker);
    return (
      <div key={blocker.id} className={`blocker blocker--${blocker.handled ? "handled" : blocker.state}`}>
        <div className="blocker__text">
          <span className="blocker__title">{title}:</span> {blocker.summary}
          {progress && <span className="hint"> · {progress}</span>}
          {blocker.state === "resolved" && blocker.lastFinding && !blocker.handled && <div className="blocker__finding">{blocker.lastFinding}</div>}
        </div>
        <div className="buttons">{buttons}</div>
      </div>
    );
  }

  const shown = details ? conversation.blockers.find(b => b.id === details) : undefined;
  return (
    <div className="pane__bar blockers">
      {open.map(renderBlocker)}
      {earlier.length > 0 && <button type="button" className="link blockers__earlier" onClick={() => setShowEarlier(!showEarlier)}>
        {showEarlier ? "Hide" : "Show"} {earlier.length === 1 ? "1 earlier blocker" : `${earlier.length} earlier blockers`}
      </button>}
      {showEarlier && earlier.map(renderBlocker)}
      {shown && <BlockerDialog conversation={conversation} blocker={shown} run={run} onClose={() => setDetails("")} />}
    </div>
  );
}
