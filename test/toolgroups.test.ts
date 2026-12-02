/* Tests for grouping runs of tool calls (shared/toolgroups.ts) and how the conversation log shows them */

import assert from "node:assert/strict";
import { test } from "node:test";
import { renderChatLog } from "../src/server/chatlog.ts";
import type { ChatItem } from "../src/server/chatmodel.ts";
import { groupToolCalls, isToolGroup, summarizeToolCalls } from "../src/shared/toolgroups.ts";

const tool = (key: string, name: string, extra: Partial<NonNullable<ChatItem["tool"]>> = {}): ChatItem => ({ key, role: "tool", html: `<span class="tool__name">${name}</span>`, tool: { name, ...extra } });
const text = (key: string): ChatItem => ({ key, role: "assistant", html: `<p>${key}</p>` });

test("Runs of two or more tool calls are grouped, a single call is not", () => {
  const entries = groupToolCalls([text("t1"), tool("a", "Read"), tool("b", "Bash", { failed: true }), tool("c", "Read"), text("t2"), tool("d", "Bash"), { key: "q", role: "question", html: "" }, tool("e", "Read"), tool("f", "Read")]);
  assert.deepEqual(entries.map(entry => isToolGroup(entry) ? `group ${entry.key}: ${entry.items.map(item => item.key).join("")}` : entry.key),
    ["t1", "group a: abc", "t2", "d", "q", "group e: ef"]);
  const group = entries[1];
  assert.ok(isToolGroup(group));
  assert.equal(group.summary, "Read 2 files, ran 1 command");
  assert.equal(group.failed, 1);
});

test("Summaries name the kinds of calls in the order they were first made", () => {
  assert.equal(summarizeToolCalls([{ name: "Grep" }, { name: "Glob" }, { name: "Read" }]), "Searched 2 times, read 1 file");
  assert.equal(summarizeToolCalls([{ name: "Edit", file: "/a/src/App.tsx" }, { name: "Write", file: "C:\\x\\chat.css" }, { name: "Edit", file: "/a/src/App.tsx" }]), "Edited App.tsx, chat.css");
  assert.equal(summarizeToolCalls(["a", "b", "c", "d", "e"].map(file => ({ name: "Edit", file: `/${file}.ts` }))), "Edited a.ts, b.ts, c.ts and 2 more");
  assert.equal(summarizeToolCalls([{ name: "mcp__x__y" }, { name: "Skill" }]), "Used 2 tools");
  assert.equal(summarizeToolCalls([{ name: "Bash" }, { name: "mcp__x__y" }]), "Ran 1 command, used 1 other tool");
  assert.equal(summarizeToolCalls([{ name: "WebSearch" }, { name: "WebFetch" }, { name: "WebFetch" }, { name: "Agent" }, { name: "TodoWrite" }]), "Searched the web, fetched 2 pages, started 1 agent, updated its plan");
});

test("The log groups tool calls as a <details>, unless collapsing is off", () => {
  const conv = { id: "c1", name: "Test", type: "claude", sessionId: "s", cwd: "/work", started: 0 } as unknown as Parameters<typeof renderChatLog>[1];
  const items = [tool("a", "Read"), tool("b", "Bash", { failed: true })];
  const grouped = renderChatLog({ title: "T" }, conv, items, new Date(0));
  assert.match(grouped, /<details class="item toolgroup"><summary>Read 1 file, ran 1 command<span class="tool__failed"> · 1 failed<\/span><\/summary><div class="toolgroup__items"><div class="item tool">/);
  const flat = renderChatLog({ title: "T" }, conv, items, new Date(0), { collapseToolCalls: false });
  assert.doesNotMatch(flat, /<details class="item toolgroup">/);
  assert.match(flat, /<div class="item tool"><span class="tool__name">Read<\/span><\/div>\n<div class="item tool">/);
});
