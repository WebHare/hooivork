/* Deep links to workspaces and conversations: the URL hash `#!/workspace/<workspace id>/conversation/<conversation
   id>`, or `#!/workspace/<workspace id>` for a workspace without a selected conversation. A link to a conversation
   may lead to a spot in its chat: `…/conversation/<conversation id>/item/<anchor>`, the anchor being a chat item's
   key or the id of a tool call. The ids are Hooivork's own:
   the workspace's (workspace's) UUID and the conversation's id in workspaces.yml, not Claude's session id. Used by the
   browser's UI (keeping the hash in sync with the selection, following it), the chat (clicking such a link), the
   tools for Claude (making links) and the VS Code extension. See "Links to conversations" in doc/ui.md */

/** A draft for a new conversation ("new-<12 hex>", see drafts.ts) has the conversation id it gets when it is sent:
    its hex digits. So a link to the draft leads to the conversation once it's started */
export function conversationIdOfDraft(draftId: string) {
  return /^new-[0-9a-f]{12}$/.test(draftId) ? draftId.slice(4) : "";
}

/** The id of the draft that becomes the conversation `convId` when it is sent */
export function draftIdOfConversation(convId: string) {
  return `new-${convId}`;
}

export interface ConversationLink {
  workspaceId: string;
  /** "" for a link to the workspace only. Also the id of a draft for a new conversation, see conversationIdOfDraft */
  convId: string;
  /** A spot in the conversation's chat: a chat item's key, or a tool call's id (ChatItem.toolUseId). Case matters */
  anchor?: string;
}

const workspaceIdPattern = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const convIdPattern = "[a-z0-9]{1,64}";
const anchorPattern = "[A-Za-z0-9_-]{1,128}";
const hashPattern = new RegExp(`^#!/workspace/(${workspaceIdPattern})(?:/conversation/(${convIdPattern})(?:/item/(${anchorPattern}))?)?/?$`, "i");

/** The hash for a workspace, or one of its conversations (and a spot in it) */
export function conversationHash({ workspaceId, convId, anchor }: ConversationLink): string {
  return `#!/workspace/${workspaceId}${convId ? `/conversation/${convId}${anchor ? `/item/${anchor}` : ""}` : ""}`;
}

/** The workspace and conversation of a hash (with its "#"), or null if it isn't such a hash */
export function parseConversationHash(hash: string): ConversationLink | null {
  let decoded = hash;
  try {
    decoded = decodeURIComponent(hash); //eg. "#%21%2Fworkspace%2F…", as a URL opened by VS Code may arrive
  } catch {
    //not encoded
  }
  const match = hashPattern.exec(decoded);
  return match ? { workspaceId: match[1].toLowerCase(), convId: match[2]?.toLowerCase() ?? "", ...match[3] && { anchor: match[3] } } : null;
}

/** The full URL of a workspace or conversation, for a backend at `baseUrl` (eg. "http://127.0.0.1:7775/") */
export function conversationUrl(baseUrl: string, link: ConversationLink): string {
  return new URL("/", baseUrl).href + conversationHash(link);
}

/** The addresses that reach a backend on this machine (as auth.ts allows them) */
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The workspace and conversation of a link in the chat, if it is a link to the backend at `origin` (the page's own
    in the browser): a hash alone (`#!/workspace/…`), or a URL with that hash whose path is "/". Its host may also be
    another loopback address with the same port, as the backend answers on all of them. null for any other link */
export function parseConversationUrl(href: string, origin: string): ConversationLink | null {
  if (href.startsWith("#"))
    return parseConversationHash(href);
  let url: URL, own: URL;
  try {
    url = new URL(href);
    own = new URL(origin);
  } catch {
    return null;
  }
  if (url.protocol !== own.protocol || url.port !== own.port || url.pathname !== "/" || url.search)
    return null;
  if (url.hostname !== own.hostname && !(loopbackHosts.has(url.hostname) && loopbackHosts.has(own.hostname)))
    return null;
  return parseConversationHash(url.hash);
}
