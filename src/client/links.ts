/* Links to workspaces and conversations in the chat (see shared/links.ts and "Links to conversations" in doc/ui.md).
   In the browser, a click on one goes to its hash, which App.tsx follows. A host that has no address bar (the VS Code
   extension, see vscode/host.ts) installs its own opener, and tells which backend the links must point to */

import { useSyncExternalStore } from "react";
import { conversationHash, conversationUrl, parseConversationUrl, type ConversationLink } from "../shared/links.ts";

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

/** Copy the full URL of a workspace or conversation to the clipboard, pointing to the backend (also in a host
    without an address bar, such as the VS Code extension) */
export function copyConversationLink(link: ConversationLink) {
  void navigator.clipboard.writeText(conversationUrl(backendOrigin || location.origin, link));
}

/** Whether the host handles the links itself: then every click goes to it, also with a modifier key */
export function hostOpensLinks() {
  return opener !== null;
}

/** Go to a workspace or conversation: in the browser by setting the hash (a history entry, so Back returns). A link
    to a spot in a chat also asks the chat to show it (see requestChatAnchor), as the hash may not change */
export function openConversationLink(link: ConversationLink) {
  if (link.convId && link.anchor)
    requestChatAnchor(link.convId, link.anchor);
  if (opener)
    opener(link);
  else
    location.hash = conversationHash(link);
}

/* A spot in a chat that a link leads to (ConversationLink.anchor): the chat pane of that conversation scrolls to it
   and highlights it once its items are loaded, and then takes the request (takeChatAnchor). Kept here, as following
   the link selects the conversation before its chat pane exists */

export interface ChatAnchorRequest {
  convId: string;
  anchor: string;
}

let anchorRequest: ChatAnchorRequest | null = null;
const anchorListeners = new Set<() => void>();

/** Ask the chat of conversation `convId` to show the item `anchor` (a chat item's key, or a tool call's id) */
export function requestChatAnchor(convId: string, anchor: string) {
  anchorRequest = { convId, anchor };
  anchorListeners.forEach(listener => listener());
}

/** The chat shows (or couldn't find) what was asked: forget the request, unless another one was made since */
export function takeChatAnchor(request: ChatAnchorRequest) {
  if (anchorRequest === request) {
    anchorRequest = null;
    anchorListeners.forEach(listener => listener());
  }
}

/** The request for a spot in the chat of conversation `convId`, null if there is none */
export function useChatAnchor(convId: string): ChatAnchorRequest | null {
  const request = useSyncExternalStore(listener => {
    anchorListeners.add(listener);
    return () => anchorListeners.delete(listener);
  }, () => anchorRequest);
  return request?.convId === convId ? request : null;
}
