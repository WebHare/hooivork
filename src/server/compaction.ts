/* What Claude Code compacted away: when a conversation's context gets nearly full (or with /compact), Claude Code
   replaces it by a summary and goes on in the same session. The transcript file keeps all entries, but the SDK's
   getSessionMessages() only returns what is in Claude's context now: the last summary and what came after it. This
   reads the messages from before, so the chat can show the whole conversation. See "Compacted conversations" in
   doc/conversations.md */

import type { SessionMessage, SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import { readFile } from "node:fs/promises";
import { getMessagesOfEntries } from "./accounts.ts";
import { findTranscriptFile } from "./editpatches.ts";

/** One time Claude Code compacted a session */
export interface Compaction {
  /** "auto": the context was nearly full. "manual": with /compact */
  trigger?: string;
  /** The tokens in Claude's context before and after it, as Claude Code reported them */
  preTokens?: number;
  postTokens?: number;
}

export interface CompactedHistory {
  /** For each compaction, oldest first: the messages that were in Claude's context just before it. A part starts with
      the summary of the previous compaction, and can repeat messages of the part before it that Claude Code kept */
  parts: SessionMessage[][];
  /** The compactions, by the uuid of the message with their summary */
  compactions: Map<string, Compaction>;
}

const noHistory: CompactedHistory = { parts: [], compactions: new Map };

/** Marks a compaction's entry. Inside a text in the transcript its quotes would be escaped */
const boundaryMark = `"subtype":"compact_boundary"`;

/** The histories read last, by transcript file: what was compacted doesn't change anymore, and the chat is read again
    for every message of a running turn. `lastBoundary`: where the file's last
    compaction was then, the history is up to date as long as it's still there */
const cache = new Map<string, { lastBoundary: number; history: CompactedHistory }>();
const maxCached = 5;

type Entry = SessionStoreEntry & { subtype?: unknown; isCompactSummary?: unknown; compactMetadata?: Record<string, unknown> };

function toCompaction(metadata: Record<string, unknown> = {}): Compaction {
  const { trigger, preTokens, postTokens } = metadata;
  return {
    ...typeof trigger === "string" ? { trigger } : {},
    ...typeof preTokens === "number" ? { preTokens } : {},
    ...typeof postTokens === "number" ? { postTokens } : {}
  };
}

/** What was compacted away in a session, nothing if it never was. `configDir`: see readTranscript */
export async function readCompactedHistory(sessionId: string, cwd: string, configDir?: string): Promise<CompactedHistory> {
  const file = await findTranscriptFile(sessionId, cwd, configDir);
  if (!file)
    return noHistory;
  const data = await readFile(file);
  const lastBoundary = data.lastIndexOf(boundaryMark);
  if (lastBoundary < 0)
    return noHistory;
  const cached = cache.get(file);
  if (cached?.lastBoundary === lastBoundary)
    return cached.history;

  const entries: Entry[] = [];
  const boundaries: number[] = [];
  const compactions = new Map<string, Compaction>();
  let compaction: Compaction | null = null; //the one whose summary is still to come
  for (const line of data.toString("utf8").split("\n")) {
    let entry: Entry;
    try {
      entry = JSON.parse(line) as Entry;
    } catch {
      continue; //empty, or still being written
    }
    if (entry?.type === "system" && entry.subtype === "compact_boundary") {
      boundaries.push(entries.length);
      compaction = toCompaction(entry.compactMetadata);
    } else if (compaction && entry?.isCompactSummary === true && entry.uuid) {
      compactions.set(entry.uuid, compaction);
      compaction = null;
    }
    entries.push(entry);
  }
  //With the transcript up to a compaction, the SDK gives the messages as they were then
  const history: CompactedHistory = {
    parts: await Promise.all(boundaries.map(end => getMessagesOfEntries(sessionId, entries.slice(0, end)))),
    compactions
  };
  if (!compaction) { //else its summary isn't written yet: read it again next time
    cache.delete(file);
    cache.set(file, { lastBoundary, history });
    if (cache.size > maxCached)
      cache.delete(cache.keys().next().value!);
  }
  return history;
}

/** Put the parts of a session's history and its current messages together: each message once, where it first was */
export function joinHistory<T extends { uuid?: string }>(parts: ReadonlyArray<readonly T[]>, compactions: ReadonlyMap<string, Compaction>): Array<T & { compaction?: Compaction }> {
  const seen = new Set<string>();
  return parts.flat().flatMap(msg => {
    if (msg.uuid) {
      if (seen.has(msg.uuid))
        return [];
      seen.add(msg.uuid);
    }
    const compaction = msg.uuid && compactions.get(msg.uuid);
    return [compaction ? { ...msg, compaction } : msg];
  });
}

/** The messages from the last compaction's summary on, all if there was none */
export function sinceCompaction<T extends { compaction?: unknown }>(messages: readonly T[]): readonly T[] {
  const idx = messages.findLastIndex(msg => msg.compaction);
  return idx < 0 ? messages : messages.slice(idx);
}

/** The summary in the message Claude Code goes on with after a compaction, without the instructions for Claude
    around it (as far as they're recognized: their wording is Claude Code's) */
export function getCompactionSummary(text: string) {
  return text
    .replace(/^\s*This session is being continued from a previous conversation[^\n]*\n/, "")
    .replace(/^\s*<system-reminder>[\s\S]*?<\/system-reminder>/, "")
    .replace(/\n(?:If you need specific details from before compaction|Continue the conversation from where it left off)[\s\S]*$/, "")
    .replace(/^\s*Summary:\s*\n/, "")
    .trim();
}
