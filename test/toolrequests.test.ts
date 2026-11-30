/* Tests for tool calls that wait for the user: Claude's questions and permission requests */

import assert from "node:assert/strict";
import { test } from "node:test";
import { getChatItems, renderQuestions } from "../src/server/chatmodel.ts";
import { buildResult, describeRequest, describeSuggestions, parseQuestions } from "../src/server/toolrequests.ts";

const questionInput = {
  questions: [
    { question: "Which library?", header: "Library", multiSelect: false, options: [{ label: "date-fns", description: "Small" }, { label: "luxon", description: "Big", preview: "import { DateTime }" }] },
    { question: "Which features?", header: "Features", multiSelect: true, options: [{ label: "A", description: "" }, { label: "B", description: "" }] }
  ]
};

test("AskUserQuestion becomes a question request", () => {
  const request = describeRequest("AskUserQuestion", questionInput, { toolUseID: "toolu_1" });
  assert.equal(request.kind, "question");
  assert.equal(request.id, "toolu_1");
  assert.deepEqual(request.kind === "question" && request.questions[0].options[1], { label: "luxon", description: "Big", preview: "import { DateTime }" });
  assert.equal(request.kind === "question" && request.questions[1].multiSelect, true);
});

test("Unexpected question input falls back to a permission request", () => {
  assert.equal(parseQuestions({ questions: "nope" }), null);
  assert.equal(describeRequest("AskUserQuestion", { questions: [] }, { toolUseID: "t" }).kind, "permission");
});

test("Other tools become permission requests with escaped details", () => {
  const request = describeRequest("Bash", { command: "rm -rf <b>x</b>", description: "Clean up" }, { toolUseID: "t", title: "Claude wants to run rm", defaultToNo: true });
  assert.equal(request.kind, "permission");
  if (request.kind !== "permission")
    return;
  assert.equal(request.title, "Claude wants to run rm");
  assert.equal(request.defaultToNo, true);
  assert.match(request.detailHtml, /&#60;b&#62;x/);
  assert.doesNotMatch(request.detailHtml, /<b>/);

  const generic = describeRequest("mcp__x__y", { a: 1 }, { toolUseID: "t" });
  assert.equal(generic.kind === "permission" && generic.title, "Claude wants to use mcp__x__y");
  assert.match(generic.kind === "permission" ? generic.detailHtml : "", /&#34;a&#34;: 1/);

  const plan = describeRequest("ExitPlanMode", { plan: "# Plan\n\n- step <script>" }, { toolUseID: "t" });
  assert.match(plan.kind === "permission" ? plan.detailHtml : "", /<h1>Plan<\/h1>/);
  assert.doesNotMatch(plan.kind === "permission" ? plan.detailHtml : "", /<script>/);
});

test("Answers to questions go into the tool input", () => {
  const request = describeRequest("AskUserQuestion", questionInput, { toolUseID: "t" });
  assert.deepEqual(buildResult(request, questionInput, { allow: true, answers: { "Which library?": "luxon", "Which features?": "A, B", } }), {
    behavior: "allow",
    updatedInput: { ...questionInput, answers: { "Which library?": "luxon", "Which features?": "A, B" } }
  });
  assert.throws(() => buildResult(request, questionInput, { allow: true, answers: { "Something else?": "x" } }), /not one of the questions/);
  assert.equal(buildResult(request, questionInput, { allow: false }).behavior, "deny");
});

test("Permission answers allow or deny the tool", () => {
  const request = describeRequest("Bash", { command: "ls" }, { toolUseID: "t" });
  assert.deepEqual(buildResult(request, { command: "ls" }, { allow: true }), { behavior: "allow", updatedInput: { command: "ls" } });
  assert.deepEqual(buildResult(request, { command: "ls" }, { allow: false, message: " not now " }), { behavior: "deny", message: "not now" });
});

test("Past questions are shown escaped in the chat", async () => {
  assert.match(renderQuestions({ questions: [{ header: "<i>", question: "Why <b>?" }] }), /&#60;i&#62;.*Why &#60;b&#62;\?/);
  assert.deepEqual(await getChatItems("", "/"), []);
});

test("The suggestions for Always allow are described per change", () => {
  assert.deepEqual(describeSuggestions([
    { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test:*" }, { toolName: "Read" }], behavior: "allow", destination: "localSettings" },
    { type: "setMode", mode: "acceptEdits", destination: "session" },
    { type: "addDirectories", directories: ["/tmp/x"], destination: "session" }
  ]), [
    "Allow Bash(npm test:*), Read in this folder (.claude/settings.local.json)",
    "Switch this conversation to accept edits",
    "Give access to /tmp/x until this turn ends"
  ]);
  assert.deepEqual(describeSuggestions([]), []);
});
