/* Asks whether to resume the conversations whose turn was cut off when Hooivork stopped (see "Resume" in
   doc/conversations.md): Resume tells Claude in each of them to go on, Ignore (also closing the dialog) leaves them
   as they are. Shown in every browser until one of them answers */

import { useRef } from "react";
import { answerCutOffTurns, useCutOffTurns } from "../cutoffturns.ts";
import { Dialog } from "./Dialog.tsx";

export function ResumeTurnsDialog() {
  const turns = useCutOffTurns();
  const resumed = useRef(false);
  if (!turns.length)
    return null;
  const count = turns.length === 1 ? "1 conversation was" : `${turns.length} conversations were`;
  return (
    <Dialog title={turns.length === 1 ? "Resume this conversation?" : "Resume these conversations?"} okLabel="Resume" cancelLabel="Ignore"
      onSubmit={async () => {
        await answerCutOffTurns(true);
        resumed.current = true;
      }}
      onClose={() => {
        if (!resumed.current)
          void answerCutOffTurns(false).catch(() => { });
      }}>
      <div className="restart-request">
        <div className="restart-request__impact">
          {count} cut off when Hooivork stopped:
          <ul>
            {turns.map(turn => <li key={turn.convId}>{turn.name || "Untitled"} <span className="hint">({turn.workspaceTitle})</span></li>)}
          </ul>
        </div>
        <div className="hint">Resume tells Claude in each of them to go on where it left off. If you ignore them they keep the status Resume, and you can still resume one by sending it a message.</div>
      </div>
    </Dialog>
  );
}
