/* Live test: writing the summary for /resume-after-summary with the real Haiku through the Agent SDK (see
   requests.live.ts for what live tests are). The summarizer itself never saves a session */

import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryFunction } from "../../src/server/conversations.ts";
import { createSummarizer } from "../../src/server/summarizer.ts";

const summarize = createSummarizer(sdkQuery as QueryFunction);
const timeout = 300_000;

const user = (text: string) => ({ type: "user", message: { role: "user", content: text } });
const assistant = (content: Array<Record<string, unknown>>) => ({ type: "assistant", message: { role: "assistant", content } });

test("The summary has what the conversation was about, and what it used", { timeout }, async () => {
  const summary = await summarize([
    user("The date in the footer of our site is wrong: it shows 2024. Fix it in src/footer/copyright.ts. And always use tabs in this project."),
    assistant([{ type: "text", text: "I'll look at the file." }, { type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "/work/site/src/footer/copyright.ts" } }]),
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "export const year = 2024;\n" }] } },
    assistant([{ type: "text", text: "The year is hard-coded. I changed it to `new Date().getFullYear()` in src/footer/copyright.ts and the tests pass. I haven't committed it yet: shall I commit it on the branch feature/footer-year?" }])
  ], new AbortController().signal);
  assert.match(summary.text, /copyright\.ts/, summary.text);
  assert.match(summary.text, /feature\/footer-year/, summary.text);
  assert.match(summary.text, /tabs/i, summary.text);
  assert.match(summary.model, /haiku/);
  assert.ok(summary.usage.output > 0 && summary.usage.responses >= 1, "it counted the tokens");
  assert.ok(summary.usage.costUsd > 0, "and the cost");
});
