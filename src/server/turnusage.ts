/* The tokens and (estimated) cost of each turn of a Claude conversation, and of all turns up to it, for the $ at the
   end of each turn in the chat. See "Usage per turn" in doc/conversations.md.

   Worked out from the usage Claude Code writes into the transcript with every response, like the context meter
   (contextstats.ts), but this also counts the responses of subagents: they have transcripts of their own, and each
   of their responses counts for the turn that ran when it came in. The costs come from models.ts */

import { getSubagentMessages, listSubagents } from "./accounts.ts";
import { isNotFromUser } from "./chatmodel.ts";
import { emptyCounts, toCounts, type TokenCounts, type Usage, type UsageMessage } from "./contextstats.ts";
import { getResponseCost } from "./models.ts";

/** Tokens and cost of some responses together */
export interface UsageAmount extends TokenCounts {
  responses: number;
  /** In dollars, at API prices. Without the responses of models whose prices aren't known (`unpricedModels`) */
  costUsd: number;
  unpricedModels: string[];
}

export interface TurnUsage {
  /** The transcript id of the message that started the turn: one you sent, or a notice (eg. a background task
      ended) that Claude went on with. Its chat items have keys starting with it */
  messageId: string;
  /** This turn's responses, subagents included */
  turn: UsageAmount;
  /** Of that, the subagents' responses */
  subagents: UsageAmount;
  /** The cost of this turn per model, most expensive first */
  models: Array<{ model: string; responses: number; costUsd: number | null }>;
  /** All turns up to and including this one */
  total: UsageAmount;
}

/** A message that starts a turn: text or an image you sent, or a notice Claude went on with after its turn had
    ended (`turnEnded`: a notice while Claude still works, eg. a subagent's hand-back, is part of that turn). Not tool
    results */
function startsTurn(msg: UsageMessage & { uuid?: string }, turnEnded: boolean) {
  if (msg.type !== "user" || msg.parent_tool_use_id || (isNotFromUser(msg) && !turnEnded))
    return false;
  const content = (msg.message as { content?: unknown } | undefined)?.content;
  if (typeof content === "string")
    return Boolean(content.trim());
  return Array.isArray(content) && content.some((block: { type?: string; text?: string }) =>
    (block.type === "text" && block.text?.trim()) || (block.type === "image" && !isNotFromUser(msg)));
}

function emptyAmount(): UsageAmount {
  return { ...emptyCounts(), responses: 0, costUsd: 0, unpricedModels: [] };
}

function add(amount: UsageAmount, tokens: TokenCounts, model: string, cost: number | null) {
  for (const key of Object.keys(tokens) as Array<keyof TokenCounts>)
    amount[key] += tokens[key];
  amount.responses++;
  if (cost === null) {
    if (!amount.unpricedModels.includes(model))
      amount.unpricedModels.push(model);
  } else {
    amount.costUsd += cost;
  }
}

interface Response {
  model: string;
  usage: Usage;
  timestamp: string;
  subagent: boolean;
}

/** The responses in some transcript messages, each once (one response is written as several messages with the same
    id). Not Claude Code's own `<synthetic>` messages */
function collectResponses(messages: readonly UsageMessage[], subagent: boolean, into: Map<string, Response>, keyPrefix: string) {
  messages.forEach((msg, idx) => {
    if (msg.type !== "assistant" || (!subagent && msg.parent_tool_use_id))
      return;
    const message = msg.message as { id?: string; model?: string; usage?: Usage } | undefined;
    if (!message?.usage || message.model === "<synthetic>")
      return;
    into.set(message.id ?? `${keyPrefix}${idx}`, { model: message.model ?? "", usage: message.usage, timestamp: msg.timestamp ?? "", subagent });
  });
}

/** The usage per turn of a conversation. `messages`: its transcript (as for the chat), `subagentTranscripts`: the
    messages of each of its subagents */
export function getTurnUsage(messages: ReadonlyArray<UsageMessage & { uuid?: string }>, subagentTranscripts: ReadonlyArray<readonly UsageMessage[]> = []): TurnUsage[] {
  interface Turn { messageId: string; started: string; responses: Response[] }
  const turns: Turn[] = [];
  const seen = new Set<string>();
  let current: Turn | null = null;
  let lastStopReason = "";
  messages.forEach((msg, idx) => {
    if (startsTurn(msg, lastStopReason !== "tool_use")) {
      current = { messageId: msg.uuid ?? `m${idx}`, started: msg.timestamp ?? "", responses: [] };
      turns.push(current);
      return;
    }
    const found = new Map<string, Response>();
    collectResponses([msg], false, found, `m${idx}-`);
    if (found.size)
      lastStopReason = (msg.message as { stop_reason?: string | null }).stop_reason ?? "";
    for (const [id, response] of found) {
      if (seen.has(id)) //a response's later messages (same id) don't count again
        continue;
      seen.add(id);
      if (!current) { //responses before the first message that starts a turn: a turn of their own
        current = { messageId: "", started: msg.timestamp ?? "", responses: [] };
        turns.push(current);
      }
      current.responses.push(response);
    }
  });
  if (!turns.length)
    return [];

  //A subagent's response counts for the last turn that had started when it came in
  const sub = new Map<string, Response>();
  subagentTranscripts.forEach((transcript, idx) => collectResponses(transcript, true, sub, `s${idx}-`));
  for (const response of sub.values()) {
    const time = Date.parse(response.timestamp);
    const turn = turns.findLast(t => Date.parse(t.started) <= time) ?? turns[0];
    turn.responses.push(response);
  }

  const total = emptyAmount();
  return turns.map(({ messageId, responses }) => {
    const turn = emptyAmount();
    const subagents = emptyAmount();
    const models = new Map<string, { model: string; responses: number; costUsd: number | null }>();
    for (const response of responses) {
      const tokens = toCounts(response.usage);
      const cost = getResponseCost(response.model, tokens, { fast: response.usage.speed === "fast" });
      add(turn, tokens, response.model, cost);
      add(total, tokens, response.model, cost);
      if (response.subagent)
        add(subagents, tokens, response.model, cost);
      const entry = models.get(response.model) ?? { model: response.model, responses: 0, costUsd: 0 };
      entry.responses++;
      entry.costUsd = cost === null || entry.costUsd === null ? null : entry.costUsd + cost;
      models.set(response.model, entry);
    }
    return {
      messageId,
      turn,
      subagents,
      models: [...models.values()].sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0)),
      total: { ...total, unpricedModels: [...total.unpricedModels] }
    };
  });
}

/** The messages of each subagent of a session, none if it has none (or no transcript yet). `configDir`: see
    readTranscript */
export async function readSubagentTranscripts(sessionId: string, cwd: string, configDir?: string): Promise<UsageMessage[][]> {
  if (!sessionId)
    return [];
  try {
    const agents = await listSubagents(sessionId, { dir: cwd }, configDir);
    return await Promise.all(agents.map(agentId => getSubagentMessages(sessionId, agentId, { dir: cwd }, configDir).catch(() => [])));
  } catch {
    return [];
  }
}
