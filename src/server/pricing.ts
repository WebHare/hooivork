/* What a response would cost at Anthropic's API prices, for the usage per turn in the chat (see turnusage.ts and
   "Usage per turn" in doc/conversations.md). Claude Code doesn't write costs into its transcript, only token counts,
   so they are worked out here. It's an estimate: on a subscription you don't pay per token at all (the turns count
   toward the plan's usage limits instead), and these prices have to be kept up to date by hand.

   Prices in dollars per million tokens, from the Claude API pricing page. Cache writes cost 1.25× the input price
   for 5 minutes and 2× for an hour; cache reads differ per model, so they are listed. Fast mode costs twice as much. */

import type { TokenCounts } from "./contextstats.ts";

interface Prices {
  input: number;
  output: number;
  cacheRead: number;
}

interface ModelPrices extends Prices {
  /** Above this many prompt tokens (input, cached or not), `long` applies to the whole request */
  longAbove?: number;
  long?: Prices;
}

/** By model id prefix: the longest one that matches counts, so "claude-opus-4-5" goes before "claude-opus-4" */
const modelPrices: Record<string, ModelPrices> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-mythos-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "claude-mythos-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "claude-fable-5": { input: 10, output: 50, cacheRead: 1 },
  "claude-mythos-5": { input: 10, output: 50, cacheRead: 1 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-1": { input: 15, output: 75, cacheRead: 1.5 },
  "claude-opus-4": { input: 15, output: 75, cacheRead: 1.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-sonnet-4-5": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-sonnet-4": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, longAbove: 100_000, long: { input: 0.5, output: 2.5, cacheRead: 0.05 } },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
  "claude-3-5-haiku": { input: 0.8, output: 4, cacheRead: 0.08 }
};

const fastMultiplier = 2;

/** The prices of a model, null if it isn't known. Ignores what Claude Code adds to a model id, eg. "[1m]" */
export function getModelPrices(model: string): ModelPrices | null {
  const id = model.replace(/\[.*\]$/, "").trim().toLowerCase();
  let best = "";
  for (const prefix of Object.keys(modelPrices))
    if ((id === prefix || id.startsWith(prefix + "-") || id.startsWith(prefix + "@")) && prefix.length > best.length)
      best = prefix;
  return best ? modelPrices[best] : null;
}

/** What one response would cost in dollars, null for a model whose prices aren't known */
export function getResponseCost(model: string, tokens: TokenCounts, { fast = false } = {}): number | null {
  const prices = getModelPrices(model);
  if (!prices)
    return null;
  const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  const { input, output, cacheRead } = prices.long && prices.longAbove && prompt > prices.longAbove ? prices.long : prices;
  //Not every response tells for how long it wrote to the cache: the rest counts as 5 minutes
  const write1h = Math.min(tokens.cacheWrite1h, tokens.cacheWrite);
  const write5m = tokens.cacheWrite - write1h;
  const cost = tokens.input * input
    + tokens.output * output
    + tokens.cacheRead * cacheRead
    + write5m * input * 1.25
    + write1h * input * 2;
  return cost / 1_000_000 * (fast ? fastMultiplier : 1);
}
