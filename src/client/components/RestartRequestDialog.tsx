/* The dialog for Claude's request to restart the backend (the restart_hooivork tool): its reason, what a restart
   would interrupt besides the conversation that asked (kept up to date), Restart now and Cancel. Shown in every
   browser until one of them answers it. Cancel tells the conversation that asked */

import { useRef } from "react";
import type { RestartRequest } from "../../shared/restart.ts";
import { cancelRestartRequest, describeRestartImpact, restartForRequest, useRestartImpact, useRestartRequest } from "../restart.ts";
import { Dialog } from "./Dialog.tsx";

export function RestartRequestDialog() {
  const request = useRestartRequest();
  //keyed by the request: a newer request shows afresh
  return request ? <RequestDialog key={request.id} request={request} /> : null;
}

function RequestDialog({ request }: { request: RestartRequest }) {
  const impact = useRestartImpact();
  const restarted = useRef(false);
  const asker = request.conversation ? `'${request.conversation}'${request.workspace ? ` in workspace '${request.workspace}'` : ""}` : "A conversation";
  //The conversation that asked waits for the answer: it is not counted
  const others = impact && { ...impact, conversations: impact.conversations.filter(c => c.convId !== request.convId) };

  return (
    <Dialog title="Restart Hooivork?" okLabel="Restart now"
      onSubmit={async () => {
        await restartForRequest();
        restarted.current = true;
      }}
      onClose={() => {
        if (!restarted.current)
          void cancelRestartRequest(request).catch(() => { });
      }}>
      <div className="restart-request">
        <div>Claude asks to restart Hooivork's backend, in {asker}:</div>
        <blockquote className="restart-request__reason">{request.reason}</blockquote>
        <div className="hint">A restart ends every shell (its terminal can be resumed) and cuts off running Claude turns (their conversations can be continued).</div>
        {others
          ? <div className={others.conversations.length || others.terminals ? "restart-request__impact" : "hint"}>
            {describeRestartImpact(others, "Besides the conversation that asked, which waits for your answer")}
            {others.conversations.length > 0 && <ul>
              {others.conversations.map(c => <li key={c.convId}>{c.name || "Untitled"} <span className="hint">({c.workspace})</span></li>)}
            </ul>}
          </div>
          : <div className="hint">Looking at what is working…</div>}
      </div>
    </Dialog>
  );
}
