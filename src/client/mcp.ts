/* The /mcp command (see "MCP servers" in doc/conversations.md): opens the dialog with the MCP servers of the
   conversation it was typed in (McpDialog.tsx), or those a new conversation of the workspace gets */

import { useSyncExternalStore } from "react";
import type { ClientCommand } from "../shared/commands.ts";

/** What the dialog shows */
export interface McpRequest {
  workspaceId: string;
  /** Undefined for a new conversation */
  convId?: string;
  /** The server typed after /mcp, to go to. "" for none */
  server: string;
}

let current: McpRequest | null = null;
const listeners = new Set<() => void>();

function set(request: McpRequest | null) {
  current = request;
  for (const listener of [...listeners])
    listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The /mcp dialog to show, null if none */
export function useMcpRequest(): McpRequest | null {
  return useSyncExternalStore(subscribe, () => current);
}

export function closeMcpDialog() {
  set(null);
}

/** The /mcp command (see hooivork.yaml): shows the MCP servers, and clears the message box */
export const mcpCommand: ClientCommand = async ({ args, workspaceId, convId, clearDraft }) => {
  set({ workspaceId, ...convId && { convId }, server: args });
  await clearDraft();
};
