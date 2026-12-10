/* The question of the selected conversation, above its message box and below its blockers: what Claude asked at the
   end of its last turn (status Has a question, see doc/conversations.md). Dismiss clears it without answering */

import { api } from "../api.ts";
import type { ConversationItem, Run } from "../conversations.ts";

export function QuestionBar({ conversation, run }: { conversation: ConversationItem; run: Run }) {
  if (!conversation.question)
    return null;
  const ids = { workspaceId: conversation.workspaceId, convId: conversation.id };
  return (
    <div className="pane__bar question-bar">
      <div className="question-bar__text">
        <span className="question-bar__title">Has a question:</span> {conversation.question}
      </div>
      <div className="buttons">
        <button disabled={!conversation.canDismiss} title="Don't answer: the conversation becomes Dismissed"
          onClick={() => void run(() => api.dismissConversation(ids))}>Dismiss</button>
      </div>
    </div>
  );
}
