/* When a conversation's browser closes by itself: when the conversation's prompt cache expires (see "Context and
   prompt cache" in doc/conversations.md), the moment the message box covers itself with the "prompt cache expired"
   overlay. Then Claude is done with the conversation for now: going on costs a full cache write anyway. See
   "Opening it" in doc/browser.md */

import { readTranscript } from "./chatmodel.ts";
import { getContextStats } from "./contextstats.ts";
import { findConversation, readState } from "./state.ts";
import { getConversationSessions } from "./summaryresume.ts";

/** When conversation `convId`'s prompt cache expires (ms since 1970), null if it has no response yet. Throws when the
    conversation is gone */
export async function getPromptCacheExpiry(convId: string): Promise<number | null> {
  const conv = findConversation(await readState(), convId);
  if (!conv)
    throw new Error(`No conversation ${convId}`);
  const session = getConversationSessions(conv).at(-1);
  const stats = session ? getContextStats(await readTranscript(session.sessionId, conv.cwd, conv.claudeConfigDir)) : null;
  return stats ? Date.parse(stats.cacheExpires) : null;
}
