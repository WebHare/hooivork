/* How full a Claude conversation's context is and how long its prompt cache stays warm, worked out from the usage
   Claude Code writes into the transcript with every response. See "Context and prompt cache" in
   doc/conversations.md */

/** Token counts of one response, or added up over several */
export interface TokenCounts {
  /** Input tokens that weren't read from or written to the cache */
  input: number;
  output: number;
  cacheRead: number;
  /** Written to the cache, in total and per lifetime (which don't always add up: not every response tells) */
  cacheWrite: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

export interface ContextStats {
  /** The model of the last response */
  model: string;
  /** What the next request sends again: the last response's input (cached or not) and output */
  contextTokens: number;
  /** The model's context window, as Claude Code last reported it, or a guess from the model */
  contextWindow: number;
  /** When the last response came in (ISO date). The prompt cache was last used then */
  lastResponse: string;
  /** How long the prompt cache lives after it was last used: 5 minutes, or an hour (eg. for a subscription) */
  cacheTtlSeconds: number;
  /** When the prompt cache expires (ISO date): lastResponse + cacheTtlSeconds. After that, the next message has to
      write the whole context to the cache again */
  cacheExpires: string;
  /** The tokens of the last response */
  last: TokenCounts;
  /** The tokens of all responses in the transcript (since the last compaction, if any) */
  total: TokenCounts & { responses: number };
}

export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
  /** "fast" in fast mode */
  speed?: string | null;
}

/** What this uses of a transcript message. `timestamp` isn't in the SDK's types, but its messages have it */
export interface UsageMessage {
  type: string;
  parent_tool_use_id?: string | null;
  timestamp?: string;
  message?: unknown;
}

const defaultContextWindow = 200_000;
const longContextWindow = 1_000_000;

/** The context window when Claude Code hasn't told it (yet): a [1m] model has a million tokens */
export function guessContextWindow(model: string, contextTokens: number) {
  return /\[1m\]/i.test(model) || contextTokens > defaultContextWindow ? longContextWindow : defaultContextWindow;
}

export function emptyCounts(): TokenCounts {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
}

export function toCounts(usage: Usage): TokenCounts {
  return {
    input: usage.input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
    cacheWrite5m: usage.cache_creation?.ephemeral_5m_input_tokens ?? 0,
    cacheWrite1h: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0
  };
}

/** The stats of a conversation from its transcript messages, null before its first response. `contextWindow`: as
    Claude Code last reported it for the conversation, if known */
export function getContextStats(messages: readonly UsageMessage[], contextWindow?: number): ContextStats | null {
  //One response is written as several messages (one per content block) with the same id and usage: count it once
  const responses = new Map<string, { model: string; usage: Usage; timestamp: string }>();
  messages.forEach((msg, idx) => {
    if (msg.type !== "assistant" || msg.parent_tool_use_id) //subagents have contexts of their own
      return;
    const message = msg.message as { id?: string; model?: string; usage?: Usage } | undefined;
    if (!message?.usage || !msg.timestamp || message.model === "<synthetic>") //eg. Claude Code's own error messages
      return;
    const key = message.id ?? `m${idx}`;
    responses.delete(key); //keep them in the order they ended
    responses.set(key, { model: message.model ?? "", usage: message.usage, timestamp: msg.timestamp });
  });
  const all = [...responses.values()];
  const lastResponse = all.at(-1);
  if (!lastResponse)
    return null;

  const total = { ...emptyCounts(), responses: all.length };
  for (const { usage } of all) {
    const counts = toCounts(usage);
    for (const key of Object.keys(counts) as Array<keyof TokenCounts>)
      total[key] += counts[key];
  }

  //Reading the cache refreshes it with the lifetime it was written with: the last response that wrote to it tells
  const lastWrite = all.findLast(({ usage }) => usage.cache_creation?.ephemeral_1h_input_tokens || usage.cache_creation?.ephemeral_5m_input_tokens);
  const cacheTtlSeconds = lastWrite?.usage.cache_creation?.ephemeral_1h_input_tokens ? 3600 : 300;

  const last = toCounts(lastResponse.usage);
  const contextTokens = last.input + last.cacheRead + last.cacheWrite + last.output;
  const lastTime = Date.parse(lastResponse.timestamp);
  return {
    model: lastResponse.model,
    contextTokens,
    contextWindow: contextWindow && contextWindow >= contextTokens ? contextWindow : guessContextWindow(lastResponse.model, contextTokens),
    lastResponse: new Date(lastTime).toISOString(),
    cacheTtlSeconds,
    cacheExpires: new Date(lastTime + cacheTtlSeconds * 1000).toISOString(),
    last,
    total
  };
}

/** The main model's context window from the modelUsage of a turn's result: the largest one, as Claude Code also uses
    smaller models for small jobs on the side */
export function getResultContextWindow(modelUsage: Record<string, { contextWindow?: number }> | undefined): number | undefined {
  const windows = Object.values(modelUsage ?? {}).map(usage => usage.contextWindow ?? 0).filter(size => size > 0);
  return windows.length ? Math.max(...windows) : undefined;
}
