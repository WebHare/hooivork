/* Tests for the context and prompt cache stats from a transcript (contextstats.ts) */

import assert from "node:assert/strict";
import { test } from "node:test";
import { getContextStats, getResultContextWindow, type UsageMessage } from "../src/server/contextstats.ts";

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

test("Without a 1-hour cache write the cache lives 5 minutes, and the context window is guessed", () => {
  const stats = getContextStats([
    response("msg1", "2026-12-02T10:00:00.000Z", { input_tokens: 10, output_tokens: 50, cache_creation_input_tokens: 300, cache_creation: { ephemeral_5m_input_tokens: 300, ephemeral_1h_input_tokens: 0 } })
  ])!;
  assert.equal(stats.cacheTtlSeconds, 300);
  assert.equal(stats.cacheExpires, "2026-12-02T10:05:00.000Z");
  assert.equal(stats.contextWindow, 200_000);

  //More than 200k tokens can only fit in a 1M window, whatever was stored
  const big = getContextStats([response("msg1", "2026-12-02T10:00:00.000Z", { input_tokens: 250_000, output_tokens: 1 })], 200_000)!;
  assert.equal(big.contextWindow, 1_000_000);
});

test("The context window of a result is that of its largest model", () => {
  assert.equal(getResultContextWindow({ haiku: { contextWindow: 200_000 }, opus: { contextWindow: 1_000_000 } }), 1_000_000);
  assert.equal(getResultContextWindow({}), undefined);
  assert.equal(getResultContextWindow(undefined), undefined);
});
