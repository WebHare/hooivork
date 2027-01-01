/* Typed access to the backend's API (server/api.ts): `await api.listWorkspaces()` is a POST to /api/listWorkspaces */

import type { API } from "../server/api.ts";
import { getTransport } from "./transport.ts";

export type { API };
export type WorkspaceRow = Awaited<ReturnType<API["listWorkspaces"]>>[number];
export type WorkspaceDetails = Awaited<ReturnType<API["getWorkspace"]>>;
export type ConversationRow = Awaited<ReturnType<API["listConversations"]>>[number];
/** A workspace folder, with what it resolves to or why it can't be resolved */
export type FolderInfo = WorkspaceDetails["folders"][number];
export type WorkFolderTypeInfo = Awaited<ReturnType<API["getWorkFolderTypes"]>>[number];
export type PluginInfo = Awaited<ReturnType<API["listPlugins"]>>[number];
export type AccountInfo = Awaited<ReturnType<API["listAccounts"]>>[number];
export type ContextStats = NonNullable<Awaited<ReturnType<API["getChat"]>>["context"]>;
export type FolderRow = Awaited<ReturnType<API["listFolders"]>>[number];
export type ChangedFile = Awaited<ReturnType<API["getChangedFiles"]>>[number];
export type CommitListInfo = Awaited<ReturnType<API["getCommitList"]>>;
export type ChatItem = Awaited<ReturnType<API["getChat"]>>["items"][number];
/** A task on Claude's own task list in a conversation (see server/claudetasks.ts) */
export type ClaudeTask = Awaited<ReturnType<API["getChat"]>>["tasks"][number];
export type TurnUsage = Awaited<ReturnType<API["getChat"]>>["turns"][number];
/** A message from another conversation that waits in a conversation or draft (see server/inbox.ts) */
export type InboxMessage = Awaited<ReturnType<API["getInbox"]>>[number];

async function call(method: string, params: unknown): Promise<unknown> {
  const response = await getTransport().call(method, JSON.stringify(params ?? null));
  if (response.status === 401)
    throw new Error("Not logged in. Open the URL that Hooivork printed when it started.");
  const body = (response.body ?? {}) as { result?: unknown; error?: string };
  if (response.status < 200 || response.status >= 300)
    throw new Error(body.error ?? `API call ${method} failed (${response.status})`);
  return body.result;
}

/** Call the API while the page goes away (closed, reloaded): the browser finishes the request after the page is
    gone. No result. The body may be at most 64 KB */
export function callWhileLeaving<M extends keyof API>(method: M, params: Parameters<API[M]>[0]) {
  getTransport().callWhileLeaving(method, JSON.stringify(params ?? null));
}

export const api = new Proxy({}, {
  get: (_target, method: string) => (params: unknown) => call(method, params)
}) as API;
