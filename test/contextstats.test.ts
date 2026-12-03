/* Tests for the context and prompt cache stats from a transcript (contextstats.ts) */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";
import type { UsageMessage } from "../src/server/contextstats.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { getContextStats, getResultContextWindow } = await import("../src/server/contextstats.ts");
const { getContextWindow, loadModels, recordContextWindows, resetLearnedModels } = await import("../src/server/models.ts");

beforeEach(() => {
  rmSync(path.join(home, "models.json"), { force: true });
  resetLearnedModels();
});

function response(id: string, timestamp: string, usage: object, extra: Partial<UsageMessage> = {}): UsageMessage {
  return { type: "assistant", timestamp, message: { id, model: "claude-opus-5-5", usage }, ...extra };
}

test("No stats before the first response", () => {
  assert.equal(getContextStats([{ type: "user", message: { content: "Hi" } }]), null);
});

test("The context is the last response's input and output, the cache lives as long as it was last written for", () => {
  const stats = getContextStats([
    { type: "user", message: { content: "Hi" } },
    response("msg1", "2026-12-02T10:00:00.000Z", { input_tokens: 10, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 20_000, cache_creation: { ephemeral_1h_input_tokens: 20_000, ephemeral_5m_input_tokens: 0 } }),
    //A response is written as several messages with the same id: counted once
    response("msg1", "2026-12-02T10:00:01.000Z", { input_tokens: 10, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 20_000, cache_creation: { ephemeral_1h_input_tokens: 20_000, ephemeral_5m_input_tokens: 0 } }),
    //A subagent's response and Claude Code's own messages don't count
    response("sub1", "2026-12-02T10:00:30.000Z", { input_tokens: 99_999, output_tokens: 1 }, { parent_tool_use_id: "toolu_1" }),
    { type: "assistant", timestamp: "2026-12-02T10:00:40.000Z", message: { id: "x", model: "<synthetic>", usage: { input_tokens: 0, output_tokens: 0 } } },
    //Only reading the cache: it keeps the lifetime it was written with
    response("msg2", "2026-12-02T10:01:00.000Z", { input_tokens: 2, output_tokens: 100, cache_read_input_tokens: 20_060, cache_creation_input_tokens: 0 })
  ], 1_000_000)!;
  assert.equal(stats.model, "claude-opus-5-5");
  assert.equal(stats.contextTokens, 2 + 100 + 20_060);
  assert.equal(stats.contextWindow, 1_000_000);
  assert.equal(stats.lastResponse, "2026-12-02T10:01:00.000Z");
  assert.equal(stats.cacheTtlSeconds, 3600);
  assert.equal(stats.cacheExpires, "2026-12-02T11:01:00.000Z");
  assert.deepEqual(stats.total, { responses: 2, input: 12, output: 150, cacheRead: 20_060, cacheWrite: 20_000, cacheWrite5m: 0, cacheWrite1h: 20_000 });
  assert.equal(stats.last.cacheRead, 20_060);
});

test("Without a 1-hour cache write the cache lives 5 minutes", () => {
  const stats = getContextStats([
    response("msg1", "2026-12-02T10:00:00.000Z", { input_tokens: 10, output_tokens: 50, cache_creation_input_tokens: 300, cache_creation: { ephemeral_5m_input_tokens: 300, ephemeral_1h_input_tokens: 0 } })
  ])!;
  assert.equal(stats.cacheTtlSeconds, 300);
  assert.equal(stats.cacheExpires, "2026-12-02T10:05:00.000Z");
});

test("Without a window reported for the conversation, the model's counts: learned, else from the table", async () => {
  const opus = [response("msg1", "2026-12-02T10:00:00.000Z", { input_tokens: 57_000, output_tokens: 500 })];
  assert.equal(getContextStats(opus)!.contextWindow, 1_000_000, "from the table");
  assert.equal(getContextWindow("claude-haiku-4-5-20251001"), 200_000, "from the table, by prefix");
  assert.equal(getContextWindow("claude-unknown-9"), 200_000, "a model not in the table");
  assert.equal(getContextWindow("claude-unknown-9[1m]"), 1_000_000, "a [1m] model");

  await recordContextWindows({ "claude-opus-5-5[1m]": { contextWindow: 2_000_000 }, "claude-unknown-9": { contextWindow: 400_000 } });
  assert.equal(getContextStats(opus)!.contextWindow, 2_000_000, "learned wins over the table");
  assert.equal(getContextWindow("claude-unknown-9"), 400_000);
  assert.equal(getContextStats(opus, 1_000_000)!.contextWindow, 1_000_000, "the conversation's own wins over the model's");

  //Kept across a restart
  assert.deepEqual(JSON.parse(readFileSync(path.join(home, "models.json"), "utf8")), { contextWindows: { "claude-opus-5-5": 2_000_000, "claude-unknown-9": 400_000 } });
  resetLearnedModels();
  assert.equal(getContextWindow("claude-unknown-9"), 200_000);
  await loadModels();
  assert.equal(getContextWindow("claude-unknown-9"), 400_000);
});

test("A window too small for what is in use gives way to the next size that fits", () => {
  const big = [{ type: "assistant", timestamp: "2026-12-02T10:00:00.000Z", message: { id: "m", model: "claude-haiku-4-5", usage: { input_tokens: 250_000, output_tokens: 1 } } }];
  assert.equal(getContextStats(big, 200_000)!.contextWindow, 1_000_000);
});

test("A broken models.json is ignored", async () => {
  writeFileSync(path.join(home, "models.json"), "{ not json");
  await loadModels();
  assert.equal(getContextWindow("claude-unknown-9"), 200_000);
});

test("The context window of a result is that of its largest model", () => {
  assert.equal(getResultContextWindow({ haiku: { contextWindow: 200_000 }, opus: { contextWindow: 1_000_000 } }), 1_000_000);
  assert.equal(getResultContextWindow({}), undefined);
  assert.equal(getResultContextWindow(undefined), undefined);
});
