/* What Hooivork knows about each Claude model, in one table: its API prices (for the usage per turn in the chat, see
   turnusage.ts and "Usage per turn" in doc/conversations.md) and its context window (for the context meter, see
   contextstats.ts and "Context and prompt cache" in doc/conversations.md). Kept up to date by hand.

   Prices: Claude Code doesn't write costs into its transcript, only token counts, so they are worked out here. It's an
   estimate: on a subscription you don't pay per token at all (the turns count toward the plan's usage limits
   instead). In dollars per million tokens, from the Claude API pricing page. Cache writes cost 1.25× the input price
   for 5 minutes and 2× for an hour; cache reads differ per model, so they are listed. Fast mode costs twice as much.

   Context windows: what Claude Code reports at the end of a turn wins. It is remembered per model (learned, kept in
   ~/.hooivork/models.json), so a conversation on a model seen before has the right one from its first response. The
   table is the fallback for a model never seen, and 200,000 tokens for a model not in the table either. */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { paths } from "./config.ts";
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

interface ModelInfo extends ModelPrices {
  /** The context window in tokens, when Claude Code hasn't reported one for the model yet */
  contextWindow: number;
}

const k200 = 200_000;
const m1 = 1_000_000;

/** By model id prefix: the longest one that matches counts, so "claude-opus-4-5" goes before "claude-opus-4". Add a
    new version as soon as it comes out: until then it silently gets the prices of an older entry of its family */
const models: Record<string, ModelInfo> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, contextWindow: m1 },
  "claude-mythos-5-2": { input: 8, output: 40, cacheRead: 0.2, contextWindow: m1 },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25, contextWindow: m1 },
  "claude-mythos-5-1": { input: 10, output: 50, cacheRead: 0.25, contextWindow: m1 },
  "claude-fable-5": { input: 10, output: 50, cacheRead: 1, contextWindow: m1 },
  "claude-mythos-5": { input: 10, output: 50, cacheRead: 1, contextWindow: m1 },
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2, contextWindow: m1 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, contextWindow: m1 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, contextWindow: m1 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, contextWindow: m1 },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5, contextWindow: m1 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5, contextWindow: m1 },
  "claude-opus-4-5": { input: 5, output: 25, cacheRead: 0.5, contextWindow: k200 },
  "claude-opus-4-1": { input: 15, output: 75, cacheRead: 1.5, contextWindow: k200 },
  "claude-opus-4": { input: 15, output: 75, cacheRead: 1.5, contextWindow: k200 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1, contextWindow: m1 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, contextWindow: m1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, contextWindow: m1 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3, contextWindow: m1 },
  "claude-sonnet-4-5": { input: 3, output: 15, cacheRead: 0.3, contextWindow: k200 },
  "claude-sonnet-4": { input: 3, output: 15, cacheRead: 0.3, contextWindow: k200 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, longAbove: 100_000, long: { input: 0.5, output: 2.5, cacheRead: 0.05 }, contextWindow: k200 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1, contextWindow: k200 },
  "claude-3-5-haiku": { input: 0.8, output: 4, cacheRead: 0.08, contextWindow: k200 }
};

/** The context window of a model that is neither learned nor in the table */
export const defaultContextWindow = k200;

/** A model id without what Claude Code adds to it (eg. "[1m]"), in lower case */
function normalize(model: string) {
  return model.replace(/\[.*\]$/, "").trim().toLowerCase();
}

/** The table's entry of a model, null if it isn't known */
export function getModelInfo(model: string): ModelInfo | null {
  const id = normalize(model);
  let best = "";
  for (const prefix of Object.keys(models))
    if ((id === prefix || id.startsWith(prefix + "-") || id.startsWith(prefix + "@")) && prefix.length > best.length)
      best = prefix;
  return best ? models[best] : null;
}

/** The prices of a model, null if it isn't known */
export function getModelPrices(model: string): ModelPrices | null {
  return getModelInfo(model);
}

/* The context windows Claude Code reported, by normalized model id */
let learned = new Map<string, number>();
let loading: Promise<void> | null = null;

/** Read the learned context windows (once). Call before getContextWindow, to know them after a restart */
export function loadModels(): Promise<void> {
  loading ??= (async () => {
    try {
      const data = JSON.parse(await readFile(paths.models, "utf8")) as { contextWindows?: Record<string, unknown> };
      for (const [model, size] of Object.entries(data.contextWindows ?? {}))
        if (typeof size === "number" && Number.isInteger(size) && size > 0 && !learned.has(model))
          learned.set(model, size);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`Cannot read ${paths.models}: ${(e as Error).message}`);
    }
  })();
  return loading;
}

/** A model's context window: as Claude Code last reported it for the model, else a million for a "[1m]" model, else
    from the table, else the default */
export function getContextWindow(model: string): number {
  return learned.get(normalize(model)) ?? (/\[1m\]/i.test(model) ? m1 : getModelInfo(model)?.contextWindow ?? defaultContextWindow);
}

/** Remember the context windows of the models in a turn's result (its modelUsage), and store them when they changed */
export async function recordContextWindows(modelUsage: Record<string, { contextWindow?: number }> | undefined) {
  await loadModels();
  let changed = false;
  for (const [model, usage] of Object.entries(modelUsage ?? {})) {
    const id = normalize(model);
    if (usage.contextWindow && usage.contextWindow > 0 && learned.get(id) !== usage.contextWindow) {
      learned.set(id, usage.contextWindow);
      changed = true;
    }
  }
  if (!changed)
    return;
  try {
    await mkdir(path.dirname(paths.models), { recursive: true });
    const tmp = `${paths.models}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ contextWindows: Object.fromEntries([...learned].sort(([a], [b]) => a.localeCompare(b))) }, null, 2) + "\n");
    await rename(tmp, paths.models); //atomic replace
  } catch (e) {
    console.error(`Cannot store the models' context windows: ${(e as Error).message}`);
  }
}

/** For the tests: forget what was learned */
export function resetLearnedModels() {
  learned = new Map;
  loading = null;
}

const fastMultiplier = 2;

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
