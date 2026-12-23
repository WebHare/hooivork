/* The /mcp command (see "MCP servers" in doc/conversations.md): opens the settings on the MCP servers page
   (McpSettings.tsx), for the conversation it was typed in, or a new conversation of the workspace */

import { useSyncExternalStore } from "react";
import type { ClientCommand } from "../shared/commands.ts";

/** What the page shows */
export interface McpRequest {
  /** Undefined when no workspace is selected: the servers Claude Code gets in your home folder */
  workspaceId?: string;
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

/** What /mcp asked to show, null if nothing */
export function useMcpRequest(): McpRequest | null {
  return useSyncExternalStore(subscribe, () => current);
}

export function clearMcpRequest() {
  set(null);
}

/** The /mcp command (see hooivork.yaml): shows the MCP servers in the settings, and clears the message box */
export const mcpCommand: ClientCommand = async ({ args, workspaceId, convId, clearDraft }) => {
  set({ workspaceId, ...convId && { convId }, server: args });
  await clearDraft();
};
