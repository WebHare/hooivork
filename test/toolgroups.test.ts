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
  //Claude's own task list is one kind, however many calls; stopping a background task isn't part of it
  assert.equal(summarizeToolCalls([{ name: "TaskCreate" }, { name: "TaskCreate" }, { name: "TaskUpdate" }, { name: "TaskList" }, { name: "Read" }, { name: "TaskGet" }]), "Updated its tasks, read 1 file");
  assert.equal(summarizeToolCalls([{ name: "TaskUpdate" }, { name: "TaskStop" }]), "Updated its tasks, used 1 other tool");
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

const thinking = (key: string): ChatItem => ({ key, role: "thinking", html: `<details class="chat-thinking">${key}</details>` });

test("Thinking before a tool call joins its run, without counting as a call; other thinking stays where it is", () => {
  const entries = groupToolCalls([thinking("k1"), tool("a", "Read"), thinking("k2"), tool("b", "Read"), thinking("k3"), text("t1"), thinking("k4"), tool("c", "Bash"), thinking("k5")]);
  assert.deepEqual(entries.map(entry => isToolGroup(entry) ? `group ${entry.key}: ${entry.items.map(item => item.key).join(" ")}` : entry.key),
    ["group k1: k1 a k2 b", "k3", "t1", "k4", "c", "k5"]);
  const group = entries[0];
  assert.ok(isToolGroup(group));
  assert.equal(group.summary, "Read 2 files");
});

test("The log has Claude's thinking only with showThinking", () => {
  const conv = { id: "c1", name: "Test", type: "claude", sessionId: "s", cwd: "/work", started: 0 } as unknown as Parameters<typeof renderChatLog>[1];
  const items = [text("t1"), thinking("k1"), tool("a", "Read")];
  assert.doesNotMatch(renderChatLog({ title: "T" }, conv, items, new Date(0)), /class="item thinking"/);
  assert.match(renderChatLog({ title: "T" }, conv, items, new Date(0), { showThinking: true }), /<div class="item thinking"><details class="chat-thinking">k1<\/details><\/div>/);
});

test("An Agent call is grouped like other tool calls; the log shows its subagent's items below it, grouped and without thinking", () => {
  const conv = { id: "c1", name: "Test", type: "claude", sessionId: "s", cwd: "/work", started: 0 } as unknown as Parameters<typeof renderChatLog>[1];
  const agent: ChatItem = { ...tool("g", "Agent"), subagent: { status: "done", items: [{ key: "p", role: "user", html: "Find it" }, thinking("k1"), tool("s1", "Grep"), tool("s2", "Read"), text("answer")] } };
  const entries = groupToolCalls([tool("a", "Read"), agent]);
  assert.ok(isToolGroup(entries[0]));
  assert.equal(entries[0].summary, "Read 1 file, started 1 agent");
  const log = renderChatLog({ title: "T" }, conv, [agent], new Date(0));
  assert.match(log, /<details class="item tool subagent"><summary><span class="tool__name">Agent<\/span><\/summary><div class="subagent__items"><div class="item user">Find it<\/div>\n<details class="item toolgroup"><summary>Searched once, read 1 file<\/summary>.*<\/details>\n<div class="item assistant"><p>answer<\/p><\/div><\/div><\/details>/s);
  assert.doesNotMatch(log, /<details class="chat-thinking">k1/);
});
