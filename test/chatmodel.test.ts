/* Tests for turning a transcript into chat items. The transcripts are written in Claude Code's own format into a
   temporary CLAUDE_CONFIG_DIR, where the SDK's getSessionMessages() reads them */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const configDir = mkdtempSync(path.join(os.tmpdir(), "hooivork-chatmodel-"));
after(() => rmSync(configDir, { recursive: true, force: true }));
process.env.CLAUDE_CONFIG_DIR = configDir; //before the SDK is loaded, as it may remember the folder

const { getChatItems, getSubagents, messagesToChatItems, readSubagentTranscripts, readTranscript, renderMarkdown, renderNotice } = await import("../src/server/chatmodel.ts");

const cwd = "/work/project";

/** Write a transcript of `entries` (chained by parentUuid) and return its session id */
function writeTranscript(entries: Array<Record<string, unknown>>) {
  const sessionId = crypto.randomUUID();
  const folder = path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(folder, { recursive: true });
  let parentUuid: string | null = null;
  const lines = entries.map((entry, idx) => {
    const uuid = crypto.randomUUID();
    const line = { parentUuid, isSidechain: false, sessionId, cwd, uuid, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, idx)).toISOString(), userType: "external", ...entry };
    parentUuid = uuid;
    return JSON.stringify(line);
  });
  writeFileSync(path.join(folder, `${sessionId}.jsonl`), lines.join("\n") + "\n");
  return sessionId;
}

/** Write the transcript of a subagent of session `sessionId`, started by the Agent call `toolUseId`, as Claude Code
    does: in <session id>/subagents/agent-<agent id>.jsonl, with the call's id in the .meta.json next to it */
function writeSubagent(sessionId: string, agentId: string, toolUseId: string, entries: Array<Record<string, unknown>>) {
  const folder = path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), sessionId, "subagents");
  mkdirSync(folder, { recursive: true });
  let parentUuid: string | null = null;
  const lines = entries.map((entry, idx) => {
    const uuid = crypto.randomUUID();
    const line = { parentUuid, isSidechain: true, agentId, sessionId, cwd, uuid, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 1, idx)).toISOString(), userType: "external", ...entry };
    parentUuid = uuid;
    return JSON.stringify(line);
  });
  writeFileSync(path.join(folder, `agent-${agentId}.jsonl`), lines.join("\n") + "\n");
  writeFileSync(path.join(folder, `agent-${agentId}.meta.json`), JSON.stringify({ agentType: "Explore", description: "x", toolUseId }));
}

/** A background task's notification as Claude Code writes it: in the user's role, marked by its origin */
const notification = `<task-notification>
<workspace-id>bwvh81k2n</workspace-id>
<tool-use-id>toolu_1</tool-use-id>
<output-file>/tmp/workspaces/bwvh81k2n.output</output-file>
<status>completed</status>
<summary>Background command "Wait 5 seconds" completed (exit code 0)</summary>
</task-notification>`;

test("Task notifications in the transcript are notices, not user messages", async () => {
  const sessionId = writeTranscript([
    { type: "user", message: { role: "user", content: "wait 5 seconds" }, origin: { kind: "human" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "sleep 5", run_in_background: true } }] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "Command running in background with ID: bwvh81k2n." }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Started the wait." }] } },
    { type: "user", message: { role: "user", content: notification }, origin: { kind: "task-notification", producer: "session-workspace" }, promptSource: "system" },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "The 5 seconds are up." }] } }
  ]);

  const items = await getChatItems(sessionId, cwd);
  assert.deepEqual(items.map(item => item.role), ["user", "tool", "assistant", "notice", "assistant"]);
  assert.equal(items[0].html, "wait 5 seconds");
  assert.equal(items[3].html, `<span class="tool__name">Background task</span> Background command &#34;Wait 5 seconds&#34; completed (exit code 0)`);
});

test("User messages without an origin (older transcripts) are still the user's", async () => {
  const sessionId = writeTranscript([
    { type: "user", message: { role: "user", content: "hello <there>" } }
  ]);
  const items = await getChatItems(sessionId, cwd);
  assert.deepEqual(items.map(({ role, html }) => ({ role, html })), [{ role: "user", html: "hello &#60;there&#62;" }]);
});

test("renderNotice shows a task notification's summary, and other text escaped", () => {
  assert.equal(renderNotice(notification.replace("Wait 5 seconds", "<wait>")), `<span class="tool__name">Background task</span> Background command &#34;&#60;wait&#62;&#34; completed (exit code 0)`);
  assert.equal(renderNotice("<b>other</b>"), "&#60;b&#62;other&#60;/b&#62;");
});

test("Images the user sent along with a message are shown before its text", async () => {
  const image = (media_type: string, data: string) => ({ type: "image", source: { type: "base64", media_type, data } });
  const sessionId = writeTranscript([
    { type: "user", message: { role: "user", content: [image("image/png", "iVBORw0KGgo="), image("image/svg+xml", "PHN2Zz4="), image("image/jpeg", "bad\"data"), { type: "text", text: "What is this?" }] }, origin: { kind: "human" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "A picture." }] } },
    { type: "user", message: { role: "user", content: [image("image/gif", "R0lGODlh")] }, origin: { kind: "human" } }
  ]);
  const items = await getChatItems(sessionId, cwd);
  assert.deepEqual(items.map(item => item.role), ["userimage", "user", "assistant", "userimage"]);
  assert.equal(items[0].html, `<figure class="chat-image"><img src="data:image/png;base64,iVBORw0KGgo=" alt=""></figure>`, "only the valid image");
  assert.equal(items[1].html, "What is this?");
  assert.equal(items[3].html, `<figure class="chat-image"><img src="data:image/gif;base64,R0lGODlh" alt=""></figure>`);
});

test("Tool calls get their result (shortened) and whether they failed, and the file an edit changed", async () => {
  const longOutput = Array.from({ length: 25 }, (_, idx) => `line ${idx + 1}`).join("\n");
  const sessionId = writeTranscript([
    { type: "user", message: { role: "user", content: "go" }, origin: { kind: "human" } },
    {
      type: "assistant", message: {
        role: "assistant", content: [
          { type: "tool_use", id: "toolu_a", name: "Bash", input: { command: "seq 25" } },
          { type: "tool_use", id: "toolu_b", name: "Edit", input: { file_path: "/work/project/src/App.tsx", old_string: "a", new_string: "b" } },
          { type: "tool_use", id: "toolu_c", name: "Read", input: { file_path: "/nope" } }
        ]
      }
    },
    {
      type: "user", message: {
        role: "user", content: [
          { type: "tool_result", tool_use_id: "toolu_a", content: longOutput },
          { type: "tool_result", tool_use_id: "toolu_b", content: [{ type: "text", text: "Edited <App>" }] },
          { type: "tool_result", tool_use_id: "toolu_c", content: "File does not exist.", is_error: true }
        ]
      }
    }
  ]);
  const items = await getChatItems(sessionId, cwd);
  assert.deepEqual(items.map(item => item.tool), [undefined, { name: "Bash" }, { name: "Edit", file: "/work/project/src/App.tsx" }, { name: "Read", failed: true }]);
  assert.match(items[1].html, /^<details class="tool__call"><summary><span class="tool__name">Bash<\/span> <code>seq 25<\/code><\/summary><pre class="tool__result">line 1\n/);
  assert.match(items[1].html, /line 20<\/pre><div class="tool__more">5 more lines<\/div><\/details>$/);
  //An edit shows its diff instead of its result
  assert.match(items[2].html, /<summary><span class="tool__name">Edit<\/span> <code>\/work\/project\/src\/App.tsx<\/code> <span class="tool__stat"><span class="tool__added">\+1<\/span> <span class="tool__removed">\u22121<\/span><\/span><\/summary><div class="tool__diff">/);
  assert.ok(!items[2].html.includes("tool__result"));
  assert.match(items[3].html, /<summary><span class="tool__name">Read<\/span> <code>\/nope<\/code> <span class="tool__failed">failed<\/span><\/summary>/);
});

test("A tool call without a result yet is a plain line", async () => {
  const sessionId = writeTranscript([
    { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_x", name: "Bash", input: { command: "sleep 100" } }] } }
  ]);
  const items = await getChatItems(sessionId, cwd);
  assert.deepEqual(items.map(({ html, tool }) => ({ html, tool })), [{ html: `<span class="tool__name">Bash</span> <code>sleep 100</code>`, tool: { name: "Bash" } }]);
});

test("web links in the chat open in a new tab, other links don't", () => {
  assert.equal(renderMarkdown("See [the docs](https://example.com/docs)."), '<p>See <a href="https://example.com/docs" target="_blank" rel="noopener noreferrer">the docs</a>.</p>\n');
  assert.match(renderMarkdown("See http://example.com"), /<a href="http:\/\/example\.com" target="_blank" rel="noopener noreferrer">/);
  assert.doesNotMatch(renderMarkdown("[mail](mailto:me@example.com) [here](#!/workspace/x)"), /target=/);
});

test("Edit calls show their diff, also before their result; a failed one shows its error", async () => {
  const sessionId = writeTranscript([
    {
      type: "assistant", message: {
        role: "assistant", content: [
          { type: "tool_use", id: "toolu_e1", name: "Edit", input: { file_path: "/work/project/a.ts", old_string: "one\ntwo\nthree", new_string: "one\n2 <b>\nthree\nfour" } },
          { type: "tool_use", id: "toolu_e2", name: "Edit", input: { file_path: "/work/project/b.ts", old_string: "x", new_string: "y", replace_all: true } },
          { type: "tool_use", id: "toolu_e3", name: "Edit", input: { file_path: "/work/project/c.ts", old_string: "p", new_string: "q" } }
        ]
      }
    },
    {
      type: "user", message: {
        role: "user", content: [
          { type: "tool_result", tool_use_id: "toolu_e2", content: "The file has been updated" },
          { type: "tool_result", tool_use_id: "toolu_e3", content: "String to replace not found in file.", is_error: true }
        ]
      }
    }
  ]);
  const [running, replaceAll, failed] = await getChatItems(sessionId, cwd);
  assert.match(running.html, /^<details class="tool__call"><summary>.*<span class="tool__added">\+2<\/span> <span class="tool__removed">\u22121<\/span><\/span><\/summary>/);
  assert.ok(running.html.includes(
    `<div class="tool__diffline tool__diffline--same"> one</div>`
    + `<div class="tool__diffline tool__diffline--del">-two</div>`
    + `<div class="tool__diffline tool__diffline--add">+2 &#60;b&#62;</div>`
    + `<div class="tool__diffline tool__diffline--same"> three</div>`
    + `<div class="tool__diffline tool__diffline--add">+four</div>`), running.html);
  assert.match(replaceAll.html, /<div class="tool__diffnote">Every occurrence<\/div>/);
  assert.ok(!replaceAll.html.includes("The file has been updated"));
  assert.equal(failed.tool?.failed, true);
  assert.ok(!failed.html.includes("tool__stat") && !failed.html.includes("tool__diff"));
  assert.match(failed.html, /<span class="tool__failed">failed<\/span><\/summary><pre class="tool__result">String to replace not found in file.<\/pre>/);
});

test("An edit's diff comes from the patch Claude Code stored with its result, with line numbers linked to the file", async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "hooivork-patch-"));
  after(() => rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, "a.ts");
  writeFileSync(file, "one\n2\nthree\n");
  const patch = [{ oldStart: 10, oldLines: 3, newStart: 10, newLines: 3, lines: [" one", "-two", "+2", " three"] }, { oldStart: 40, oldLines: 1, newStart: 40, newLines: 2, lines: [" x", "+y"] }];
  const sessionId = writeTranscript([
    {
      type: "assistant", message: {
        role: "assistant", content: [
          { type: "tool_use", id: "toolu_p1", name: "Edit", input: { file_path: file, old_string: "two", new_string: "2" } },
          { type: "tool_use", id: "toolu_p2", name: "Write", input: { file_path: path.join(folder, "new.ts"), content: "fresh" } }
        ]
      }
    },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_p1", content: "The file has been updated." }] }, toolUseResult: { filePath: file, oldString: "two", newString: "2", originalFile: "one\ntwo\nthree\n", structuredPatch: patch, userModified: false, replaceAll: false } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_p2", content: "File created." }] }, toolUseResult: { type: "create", filePath: path.join(folder, "new.ts"), content: "fresh", structuredPatch: [] } }
  ]);
  const [edit, write] = await getChatItems(sessionId, cwd, new Set, [folder]);
  assert.match(edit.html, /<span class="tool__added">\+2<\/span> <span class="tool__removed">−1<\/span>/);
  assert.ok(edit.html.includes(`<div class="tool__diffline tool__diffline--del"><span class="tool__diffno"></span>-two</div>`), edit.html);
  assert.match(edit.html, /<div class="tool__diffline tool__diffline--add"><span class="tool__diffno"><a class="file-link file-link--editor" data-file="[^"]*a\.ts" title="[^"]*a\.ts:11" data-line="11" href="vscode:\/\/file[^"]*a\.ts:11">11<\/a><\/span>\+2<\/div>/);
  assert.match(edit.html, /tool__diffline--sep"><span class="tool__diffno"><\/span>⋯<\/div>/);
  assert.match(edit.html, /data-line="41"[^>]*>41<\/a><\/span>\+y<\/div>/);
  //A Write that created its file has no hunks: the diff from its input stays, without line numbers
  assert.ok(write.html.includes(`<div class="tool__diffline tool__diffline--add">+fresh</div>`), write.html);
});

test("Thinking with a summary is an item of its own; thinking with only a signature, or redacted, is left out", async () => {
  const sessionId = writeTranscript([
    { type: "user", message: { role: "user", content: "Is 9991 prime?" }, origin: { kind: "human" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "thinking", thinking: "", signature: "sig1" }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "thinking", thinking: "I'm factoring 9991 as `100² − 3²`.\n\nSo it's <not> prime.\n", signature: "sig2" }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "redacted_thinking", data: "xyz" }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "No: 97 × 103." }] } }
  ]);
  const items = await getChatItems(sessionId, cwd);
  assert.deepEqual(items.map(item => item.role), ["user", "thinking", "assistant"]);
  assert.equal(items[1].html, `<details class="chat-thinking"><summary><span class="chat-thinking__label">Thinking</span> <span class="chat-thinking__preview">I&#39;m factoring 9991 as \`100² − 3²\`.</span></summary>`
    + `<div class="chat-thinking__text"><p>I'm factoring 9991 as <code>100² − 3²</code>.</p>\n<p>So it's &lt;not&gt; prime.</p>\n</div></details>`);
});

test("report_open_question calls aren't shown in the chat", async () => {
  const sessionId = writeTranscript([
    { type: "user", message: { role: "user", content: "rename a file" }, origin: { kind: "human" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_q", name: "mcp__hooivork__report_open_question", input: { question: "Which file?" } }] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_q", content: "Recorded." }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Which file should I rename?" }] } }
  ]);
  const items = await getChatItems(sessionId, cwd);
  assert.deepEqual(items.map(item => item.role), ["user", "assistant"]);
});

test("A subagent's work is shown below its Agent call, with its own tool calls, diffs and subagents", async () => {
  const sessionId = writeTranscript([
    { type: "user", message: { role: "user", content: "look around" }, origin: { kind: "human" } },
    {
      type: "assistant", message: {
        role: "assistant", stop_reason: "tool_use", content: [
          { type: "tool_use", id: "toolu_a1", name: "Agent", input: { description: "Find the <chat> code", prompt: "Find it", subagent_type: "Explore" } },
          { type: "tool_use", id: "toolu_a2", name: "Agent", input: { description: "Watch the build", prompt: "Watch it", run_in_background: true } },
          { type: "tool_use", id: "toolu_a3", name: "Agent", input: { description: "Old style", prompt: "No transcript" } }
        ]
      }
    },
    {
      type: "user", message: {
        role: "user", content: [
          { type: "tool_result", tool_use_id: "toolu_a1", content: "It's in chatmodel.ts" },
          { type: "tool_result", tool_use_id: "toolu_a2", content: "Async agent launched successfully." },
          { type: "tool_result", tool_use_id: "toolu_a3", content: "Done without a transcript" }
        ]
      }
    },
    { type: "assistant", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Found it." }] } }
  ]);
  const hunk = { oldStart: 7, oldLines: 1, newStart: 7, newLines: 1, lines: ["-a", "+b"] };
  writeSubagent(sessionId, "agentone", "toolu_a1", [
    { type: "user", message: { role: "user", content: "Find it" } },
    { type: "assistant", message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_s1", name: "Grep", input: { pattern: "chat" } }] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_s1", content: "src/server/chatmodel.ts" }] } },
    { type: "assistant", message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_s2", name: "Edit", input: { file_path: "/work/project/a.ts", old_string: "a", new_string: "b" } }] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_s2", content: "Updated" }] }, toolUseResult: { structuredPatch: [hunk] } },
    { type: "assistant", message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_s3", name: "Agent", input: { description: "Dig deeper", prompt: "Dig" } }] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_s3", content: "Deep" }] } },
    { type: "assistant", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "It's in **chatmodel.ts**" }] } }
  ]);
  writeSubagent(sessionId, "agentnested", "toolu_s3", [
    { type: "user", message: { role: "user", content: "Dig" } },
    { type: "assistant", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Deep" }] } }
  ]);
  //Runs in the background: its call returned at once, its transcript doesn't end with an answer yet
  writeSubagent(sessionId, "agenttwo", "toolu_a2", [
    { type: "user", message: { role: "user", content: "Watch it" } },
    { type: "assistant", message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_b1", name: "Bash", input: { command: "npm run build" } }] } }
  ]);

  const items = await getChatItems(sessionId, cwd);
  assert.deepEqual(items.map(item => item.role), ["user", "tool", "tool", "tool", "assistant"]);
  const [, done, background, plain] = items;
  assert.equal(done.html, `<span class="tool__name">Agent</span> <span class="tool__agent-type">Explore</span> <code>Find the &#60;chat&#62; code</code> <span class="tool__count">3 tool calls</span>`);
  assert.equal(done.subagent?.status, "done");
  const nested = done.subagent!.items;
  assert.deepEqual(nested.map(item => item.role), ["user", "tool", "tool", "tool", "assistant"]);
  assert.equal(nested[0].html, "Find it");
  assert.equal(nested[0].messageId, undefined, "a subagent's prompt can't be forked from");
  assert.match(nested[1].html, /chatmodel\.ts/, "its tool calls have their results");
  assert.match(nested[2].html, /<span class="tool__diffno">7<\/span>\+b/, "its edits have the diff from the patch in its transcript");
  assert.equal(nested[3].subagent?.status, "done", "a subagent's own subagent is nested again");
  assert.deepEqual(nested[3].subagent?.items.map(item => item.html), ["Dig", "<p>Deep</p>\n"]);
  assert.equal(nested[4].html, "<p>It's in <strong>chatmodel.ts</strong></p>\n");

  //Not finished while Claude Code no longer runs: stopped. While it runs: running
  assert.equal(background.subagent?.status, "stopped");
  assert.match(background.html, /<span class="tool__status">stopped<\/span> <span class="tool__count">1 tool call<\/span>$/);
  const [messages, subagents] = await Promise.all([readTranscript(sessionId, cwd), readSubagentTranscripts(sessionId, cwd)]);
  const active = messagesToChatItems(messages, new Set, [], undefined, getSubagents(subagents, true));
  assert.equal(active[2].subagent?.status, "running");
  assert.equal(active[1].subagent?.status, "done");

  //Without a transcript of its subagent, an Agent call is an ordinary tool call
  assert.equal(plain.subagent, undefined);
  assert.match(plain.html, /Done without a transcript/);
});

test("A failed subagent shows its error at the end of its items", async () => {
  const sessionId = writeTranscript([
    { type: "assistant", message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_f1", name: "Agent", input: { description: "Try", prompt: "Try" } }] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_f1", content: "[Request interrupted by user]", is_error: true }] } }
  ]);
  writeSubagent(sessionId, "agentfail", "toolu_f1", [
    { type: "user", message: { role: "user", content: "Try" } }
  ]);
  const [call] = await getChatItems(sessionId, cwd);
  assert.equal(call.subagent?.status, "failed");
  assert.equal(call.tool?.failed, true, "counted as failed in its group");
  assert.match(call.html, /<span class="tool__failed">failed<\/span>$/);
  assert.deepEqual(call.subagent?.items.map(item => item.role), ["user", "notice"]);
  assert.match(call.subagent!.items[1].html, /Request interrupted by user/);
});
