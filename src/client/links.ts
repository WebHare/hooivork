/* Links to workspaces and conversations in the chat (see shared/links.ts and "Links to conversations" in doc/ui.md).
   In the browser, a click on one goes to its hash, which App.tsx follows. A host that has no address bar (the VS Code
   extension, see vscode/host.ts) installs its own opener, and tells which backend the links must point to */

import { conversationHash, parseConversationUrl, type ConversationLink } from "../shared/links.ts";

export type LinkOpener = (link: ConversationLink) => void;

let opener: LinkOpener | null = null;
let backendOrigin = "";

/** Let the host open links to conversations. `origin`: the backend's, eg. "http://127.0.0.1:7775" */
export function setConversationLinkOpener(origin: string, open: LinkOpener | null) {
  backendOrigin = origin;
  opener = open;
}

/** The workspace and conversation a link in the chat leads to, if it is one to this Hooivork. null for others */
export function getConversationLink(href: string): ConversationLink | null {
  return parseConversationUrl(href, backendOrigin || location.origin);
}

/** Whether the host handles the links itself: then every click goes to it, also with a modifier key */
export function hostOpensLinks() {
  return opener !== null;
}

/** Go to a workspace or conversation: in the browser by setting the hash (a history entry, so Back returns) */
export function openConversationLink(link: ConversationLink) {
  if (opener)
    opener(link);
  else
    location.hash = conversationHash(link);
}
