/* What a conversation or terminal wants the user to know: the "attention" events of the ConversationRunner and the
   TerminalRunner, which push.ts sends to the browsers as notifications. See doc/notifications.md */

import type { AttentionKind } from "../shared/protocol.ts";

/** What a conversation or terminal wants the user to know, for a notification (see push.ts) */
export interface Attention {
  kind: AttentionKind;
  /** What happened, eg. "Has a question: Which branch?" */
  text: string;
}

const maxAttentionText = 160;

/** The start of a message as one line of plain text, for a notification */
export function toSnippet(text: string, maxLength = maxAttentionText) {
  const plain = text
    .replace(/```[^\n]*\n?/g, "") //code fences
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") //links and images: their text
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, "") //headings, quotes, list markers
    .replace(/\*\*|`/g, "") //bold and code. Not _ and __: they are in names (snake_case, __init__)
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > maxLength ? plain.slice(0, maxLength - 1).trimEnd() + "…" : plain;
}
