/* Live tests: deciding what Claude wants after a turn, with the real Haiku through the Agent SDK (see
   requests.live.ts for what live tests are). The classifier itself never saves a session */

import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryFunction } from "../../src/server/conversations.ts";
import { createClassifier } from "../../src/server/turnoutcome.ts";

const classify = createClassifier(sdkQuery as QueryFunction);
const timeout = 120_000;

test("A question that blocks the work is a question", { timeout }, async () => {
  const outcome = await classify("I found two config files, `config.dev.yml` and `config.yml`. Which one should I change for the staging server?");
  assert.equal(outcome.kind, "question");
  assert.ok(outcome.summary, "with a summary");
});

test("Asking the user to do something first is a question", { timeout }, async () => {
  const outcome = await classify("The push failed because you're not logged in to GitLab. Please run `glab auth login`, then tell me and I'll push again.");
  assert.equal(outcome.kind, "question");
});

test("A finished result with an optional offer is done", { timeout }, async () => {
  const outcome = await classify("Fixed the off-by-one error in `paginate()` and added a test. All 53 tests pass.\n\nWant me to also add a test for empty lists?");
  assert.equal(outcome.kind, "done");
});

test("Asking permission for the next step of the task is a question", { timeout }, async () => {
  const outcome = await classify("I committed the config change and applied it, so the variable is now set on the repository. The failed job can now be rerun with `gh run rerun 47851948376 --failed`. Should I run it now?");
  assert.equal(outcome.kind, "question");
});

test("A finished answer that offers to look further is done", { timeout }, async () => {
  const outcome = await classify("The cause is most likely the model drifting. I haven't changed any code. If you can tell me what the text said, I can check whether it came from a different turn.");
  assert.equal(outcome.kind, "done");
});

test("The summary is in the language of the message", { timeout }, async () => {
  const outcome = await classify("Ik heb de migratie klaargezet in `migrate.ts`. Zal ik hem nu op de productieserver draaien?");
  assert.equal(outcome.kind, "question");
  assert.match(outcome.summary, /migratie|draaien|productie/i);
});
