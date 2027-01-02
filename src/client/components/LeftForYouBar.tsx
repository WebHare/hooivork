/* "Left for you": the steps only you can do that Claude left in the selected conversation, above its message box
   (see "Left for you" in doc/conversations.md). Done: you did it, and Claude is told with your next message. Ignore: it
   goes off the list, and Claude isn't told. Neither starts a turn. The ones you handled are behind "Show N earlier items", where you can put
   one back */

import { useState } from "react";
import { api } from "../api.ts";
import { formatDate, type ConversationItem, type Run } from "../conversations.ts";

type LeftRow = ConversationItem["leftForUser"][number];

export function LeftForYouBar({ conversation, run }: { conversation: ConversationItem; run: Run }) {
  const [showEarlier, setShowEarlier] = useState(false);
  const items = conversation.leftForUser;
  if (!items.length)
    return null;
  const open = items.filter(item => !item.outcome);
  const earlier = items.filter(item => item.outcome);
  const readOnly = Boolean(conversation.archived);
  const set = (item: LeftRow, outcome: "done" | "ignored" | null) =>
    void run(() => api.setLeftForUser({ workspaceId: conversation.workspaceId, convId: conversation.id, itemId: item.id, outcome }));

  function renderItem(item: LeftRow) {
    return (
      <div key={item.id} className={`leftforyou__item${item.outcome ? ` leftforyou__item--handled leftforyou__item--${item.outcome}` : ""}`}>
        <div className="leftforyou__text">
          <span className="leftforyou__title">{item.outcome === "done" ? "Done:" : item.outcome === "ignored" ? "Ignored:" : "Left for you:"}</span>{" "}
          <span className="leftforyou__step">{item.text}</span>
          {item.handled && <span className="hint"> · {formatDate(item.handled)}</span>}
        </div>
        <div className="buttons">
          {item.outcome
            ? <button disabled={readOnly} title="Put it back on the list: it is still to do" onClick={() => set(item, null)}>Put back</button>
            : <>
              <button className="primary" disabled={readOnly} title="I did it. Claude is told with your next message" onClick={() => set(item, "done")}>Done</button>
              <button disabled={readOnly} title="Take it off the list. Claude isn't told" onClick={() => set(item, "ignored")}>Ignore</button>
            </>}
        </div>
      </div>
    );
  }

  return (
    <div className="pane__bar leftforyou">
      {open.map(renderItem)}
      {earlier.length > 0 && <button type="button" className="link leftforyou__earlier" onClick={() => setShowEarlier(!showEarlier)}>
        {showEarlier ? "Hide" : "Show"} {earlier.length === 1 ? "1 earlier item" : `${earlier.length} earlier items`}
      </button>}
      {showEarlier && earlier.map(renderItem)}
    </div>
  );
}
