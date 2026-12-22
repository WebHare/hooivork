/* Tests for the usage per turn (turnusage.ts) and the prices (models.ts) */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { UsageMessage } from "../src/server/contextstats.ts";
import { getModelPrices, getResponseCost } from "../src/server/models.ts";
import { getTurnUsage } from "../src/server/turnusage.ts";

type Message = UsageMessage & { uuid?: string };

function user(uuid: string, timestamp: string, content: unknown): Message {
  return { type: "user", uuid, timestamp, message: { content } };
}

function response(id: string, timestamp: string, usage: object, model = "claude-opus-5-5"): Message {
  return { type: "assistant", timestamp, message: { id, model, usage } };
}

const tokens = (counts: Partial<Record<"input" | "output" | "cacheRead" | "cacheWrite" | "cacheWrite5m" | "cacheWrite1h", number>>) =>
  ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite5m: 0, cacheWrite1h: 0, ...counts });

test("Prices are found by model id prefix, the longest one first", () => {
  assert.equal(getModelPrices("claude-opus-5-5")?.input, 4);
  assert.equal(getModelPrices("claude-opus-5-5[1m]")?.input, 4);
  assert.equal(getModelPrices("claude-opus-4-5-20251101")?.input, 5);
  assert.equal(getModelPrices("claude-opus-4-20250514")?.input, 15);
  assert.equal(getModelPrices("claude-sonnet-5-5")?.cacheRead, 0.1);
  assert.equal(getModelPrices("claude-opus-5-6")?.cacheRead, 0.2, "not Opus 5's, which \"claude-opus-5\" would give");
  assert.equal(getModelPrices("claude-sonnet-5-6")?.cacheRead, 0.1, "not Sonnet 5's");
  assert.equal(getModelPrices("gpt-5"), null);
});

test("The cost counts input, output, cache reads and writes at their own prices", () => {
  //Opus 5.5: $4 in, $20 out, $0.20 cache read; writes 1.25x (5 minutes) and 2x (1 hour) the input price
  const cost = getResponseCost("claude-opus-5-5", tokens({ input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 2_000_000, cacheWrite1h: 1_000_000 }))!;
  assert.equal(Math.round(cost * 100) / 100, 4 + 20 + 0.2 + 5 + 8);
  assert.equal(getResponseCost("claude-opus-5-5", tokens({ output: 1_000_000 }), { fast: true }), 40);
  //Haiku 5.5 costs more above 100K prompt tokens
  assert.equal(getResponseCost("claude-haiku-5-5", tokens({ input: 200_000 })), 0.1);
  assert.equal(getResponseCost("some-other-model", tokens({ input: 1 })), null);
});

test("Responses count for the turn they're in, subagents by when they came in", () => {
  const turns = getTurnUsage([
    user("u1", "2026-12-02T10:00:00.000Z", "Hi"),
    response("msg1", "2026-12-02T10:00:01.000Z", { input_tokens: 1_000_000, output_tokens: 0 }),
    //One response written as two messages: counted once
    response("msg1", "2026-12-02T10:00:02.000Z", { input_tokens: 1_000_000, output_tokens: 0 }),
    //Tool results don't start a turn
    user("t1", "2026-12-02T10:00:03.000Z", [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }]),
    //A notice while Claude still works (it asked for a tool) is part of the turn
    { ...response("msg2a", "2026-12-02T10:00:03.700Z", { input_tokens: 0, output_tokens: 0 }), message: { id: "msg2a", model: "claude-opus-5-5", stop_reason: "tool_use", usage: {} } },
    { ...user("n1", "2026-12-02T10:00:03.800Z", "<agent-message>Done</agent-message>"), origin: { kind: "task-notification" } } as Message,
    response("msg2", "2026-12-02T10:00:04.000Z", { input_tokens: 0, output_tokens: 1_000_000 }),
    { type: "assistant", timestamp: "2026-12-02T10:00:05.000Z", message: { id: "x", model: "<synthetic>", usage: { input_tokens: 5 } } },
    user("u2", "2026-12-02T10:05:00.000Z", [{ type: "text", text: "More" }]),
    response("msg3", "2026-12-02T10:05:01.000Z", { input_tokens: 0, output_tokens: 10 }, "mystery-model")
  ], [[
    { type: "user", timestamp: "2026-12-02T10:00:03.500Z", message: { content: "Look this up" } },
    response("sub1", "2026-12-02T10:00:03.600Z", { input_tokens: 1_000_000, output_tokens: 0 }, "claude-haiku-5-5")
  ]]);

  assert.deepEqual(turns.map(turn => turn.messageId), ["u1", "u2"]);
  const [first, second] = turns;
  assert.equal(first.turn.responses, 4);
  assert.equal(first.turn.input, 2_000_000);
  assert.equal(first.turn.output, 1_000_000);
  //The subagent's Haiku prompt is above 100K tokens: $0.50 per million
  assert.equal(Math.round(first.turn.costUsd * 1000) / 1000, 4 + 20 + 0.5);
  assert.equal(first.subagents.responses, 1);
  assert.deepEqual(first.models.map(model => model.model), ["claude-opus-5-5", "claude-haiku-5-5"]);
  assert.deepEqual(first.total, first.turn);

  assert.equal(second.turn.responses, 1);
  assert.equal(second.turn.costUsd, 0);
  assert.deepEqual(second.turn.unpricedModels, ["mystery-model"]);
  assert.equal(second.models[0].costUsd, null);
  assert.equal(second.total.responses, 5);
  assert.equal(second.total.output, 1_000_010);
  assert.deepEqual(second.total.unpricedModels, ["mystery-model"]);
  assert.deepEqual(first.total.unpricedModels, [], "earlier totals aren't changed afterwards");
});

test("No turns without messages", () => {
  assert.deepEqual(getTurnUsage([]), []);
});

test("A notice after the turn ended starts a turn of its own", () => {
  const turns = getTurnUsage([
    user("u1", "2026-12-02T10:00:00.000Z", "Hi"),
    { ...response("msg1", "2026-12-02T10:00:01.000Z", {}), message: { id: "msg1", model: "claude-opus-5-5", stop_reason: "end_turn", usage: { output_tokens: 5 } } },
    { ...user("n1", "2026-12-02T10:10:00.000Z", "<task-notification><summary>Done</summary></task-notification>"), origin: { kind: "task-notification" } } as Message,
    response("msg2", "2026-12-02T10:10:01.000Z", { output_tokens: 7 })
  ]);
  assert.deepEqual(turns.map(turn => [turn.messageId, turn.turn.output, turn.total.output]), [["u1", 5, 5], ["n1", 7, 12]]);
});
