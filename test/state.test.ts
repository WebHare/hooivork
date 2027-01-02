/* Tests for the parts that don't need a browser, Claude or a shell. They run against a temporary data folder */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import * as YAML from "yaml";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const config = await import("../src/server/config.ts");
const state = await import("../src/server/state.ts");
const { Auth, loadToken } = await import("../src/server/auth.ts");

test("data lives in HOOIVORK_HOME", async () => {
  assert.equal(config.homeDir, home);
  await config.ensureHomeDir();
  assert.deepEqual(await config.loadConfig(), { port: config.defaultPort, host: "127.0.0.1", plugins: {} });
});

test("the data of UniCoder (the old name) moves to the new folder, unless that exists", async () => {
  const from = path.join(home, "legacy-old"), to = path.join(home, "legacy-new");
  assert.equal(await config.migrateLegacyHomeDir(from, to), false, "nothing to move");
  mkdirSync(from);
  writeFileSync(path.join(from, "tasks.yml"), "tasks: []\n");
  assert.equal(await config.migrateLegacyHomeDir(from, to), true);
  assert.ok(!existsSync(from));
  assert.equal(readFileSync(path.join(to, "tasks.yml"), "utf8"), "tasks: []\n");
  mkdirSync(from);
  assert.equal(await config.migrateLegacyHomeDir(from, to), false, "the new folder already exists");
  assert.ok(existsSync(from));
});

test("tasks.yml and tasks/ are renamed after workspaces, unless the new names exist", async () => {
  const dir = path.join(home, "rename-test");
  mkdirSync(path.join(dir, "tasks", "x"), { recursive: true });
  writeFileSync(path.join(dir, "tasks.yml"), "tasks: []\n");
  writeFileSync(path.join(dir, "tasks.yml.pre-merge"), "old\n");
  assert.deepEqual(await config.renameOldTaskFiles(dir), ["tasks.yml", "tasks.yml.pre-merge", "tasks"]);
  assert.equal(readFileSync(path.join(dir, "workspaces.yml"), "utf8"), "tasks: []\n");
  assert.equal(readFileSync(path.join(dir, "workspaces.yml.pre-merge"), "utf8"), "old\n");
  assert.ok(existsSync(path.join(dir, "workspaces", "x")));
  assert.ok(!existsSync(path.join(dir, "tasks")) && !existsSync(path.join(dir, "tasks.yml")));
  assert.deepEqual(await config.renameOldTaskFiles(dir), [], "nothing left to rename");

  writeFileSync(path.join(dir, "tasks.yml"), "newer\n");
  assert.deepEqual(await config.renameOldTaskFiles(dir), [], "the new name already exists");
  assert.equal(readFileSync(path.join(dir, "workspaces.yml"), "utf8"), "tasks: []\n");
});

test("ids that become folder names are validated", () => {
  const workspaceId = state.newWorkspaceId();
  assert.equal(config.getConversationLogPath(workspaceId, "abc123"), path.join(home, "workspaces", workspaceId, "conversations", "abc123.html"));
  assert.throws(() => config.getWorkspaceDir("../etc"), /Invalid workspace id/);
  assert.throws(() => config.getConversationLogPath(workspaceId, "../x"), /Invalid conversation id/);
});

test("state updates run one at a time and survive a failing update", async () => {
  assert.deepEqual(await state.readState(), { workspaces: [] });
  let changes = 0;
  state.stateEvents.on("changed", () => ++changes);

  const add = (title: string) => state.updateState(async s => {
    await new Promise(resolve => setTimeout(resolve, 5)); //give the other updates the chance to interfere
    const now = new Date().toISOString();
    s.workspaces.push({ id: state.newWorkspaceId(), title, started: now, updated: now, folders: [], conversations: [] });
  });
  await Promise.all([add("one"), add("two"), add("three")]);
  await assert.rejects(state.updateState(() => {
    throw new Error("nope");
  }), /nope/);
  await add("four");

  assert.deepEqual((await state.readState()).workspaces.map(t => t.title), ["one", "two", "three", "four"]);
  assert.equal(changes, 4);
});

test("working folders", async () => {
  assert.equal(await state.resolveWorkFolder({ type: "folder", value: "~/projects" }), path.join(os.homedir(), "projects"));
  assert.equal(state.describeWorkFolder({ type: "folder", value: "~/projects" }), "~/projects");
  //a type whose plugin isn't loaded
  await assert.rejects(state.resolveWorkFolder({ type: "webhare:module", value: "x" }), /Unknown working folder type/);
  assert.equal(state.describeWorkFolder({ type: "webhare:module", value: "x" }), "webhare:module x");
});

test("workspaces from before they had folders of their own get a copy of their workspace's folders", async () => {
  const { readFile, writeFile } = await import("node:fs/promises");
  const { existsSync } = await import("node:fs");
  const saved = await readFile(config.paths.workspacesFile, "utf8");
  const backup = config.paths.workspacesFile + ".pre-merge";
  const workspace = (id: string, old: object) => ({ id, title: id, started: "2026-01-01T00:00:00.000Z", conversations: [], ...old });
  const shared = [{ type: "folder", value: "~/projects/hooivork/" }, { type: "webhare:module", value: "dev" }];
  const old = JSON.stringify({ //JSON is YAML too
    workspaces: [
      { id: "w1", title: "hooivork", folders: shared },
      { id: "w2", title: "unused", folders: [{ type: "folder", value: "/unused" }] }
    ],
    tasks: [
      workspace("a", { workspace: "w1" }),
      workspace("b", { workspace: "w1" }),
      workspace("c", { workspace: "gone" }),
      workspace("d", { workFolder: { type: "folder", value: "/older" } }) //from before workspaces
    ]
  });
  await writeFile(config.paths.workspacesFile, old);

  const migrated = await state.readState();
  assert.deepEqual(Object.keys(migrated), ["workspaces"], "the workspaces are gone");
  assert.deepEqual(migrated.workspaces.map(t => t.folders), [shared, shared, [], [{ type: "folder", value: "/older" }]]);
  assert.notEqual(migrated.workspaces[0].folders, migrated.workspaces[1].folders, "each workspace has its own copy");
  assert.ok(migrated.workspaces.every(t => !("workspace" in t) && !("workFolder" in t)));
  assert.deepEqual(await state.readState(), migrated, "reading it again gives the same");

  await state.updateState(() => { });
  assert.equal(await readFile(backup, "utf8"), old, "the old file is kept before it is first written");
  assert.deepEqual(await state.readState(), migrated, "and so does reading what was written");
  await writeFile(config.paths.workspacesFile, old.replace("hooivork", "other"));
  await state.updateState(() => { });
  assert.equal(await readFile(backup, "utf8"), old, "an existing backup isn't overwritten");

  await writeFile(config.paths.workspacesFile, saved);
  const { rm } = await import("node:fs/promises");
  await rm(backup);
  await state.updateState(() => { });
  assert.ok(!existsSync(backup), "a current file gets no backup");
});

test("workspaces.yml lists the workspaces, their conversations are in the workspace's folder", async () => {
  const { readFile, writeFile, rm } = await import("node:fs/promises");
  const YAML = await import("yaml");
  const saved = await readFile(config.paths.workspacesFile, "utf8");
  const backup = config.paths.workspacesFile + ".pre-split";
  const id1 = state.newWorkspaceId(), id2 = state.newWorkspaceId();
  const conv = (id: string) => ({ id, sessionId: "", name: id, prompt: "hello", started: "2026-01-01T00:00:00.000Z", startFolder: "/x", cwd: "/x" });
  const todo = { id: "aaaaaaaaaaaa", title: "Write it", created: "2026-01-01T00:00:00.000Z" };
  const workspace = (id: string, extra: object) => ({ id, title: id, started: "2026-01-01T00:00:00.000Z", updated: "2026-01-01T00:00:00.000Z", folders: [], ...extra });
  //From before the split: everything under `tasks`
  const old = YAML.stringify({ tasks: [workspace(id1, { conversations: [conv("c1"), conv("c2")], todos: [todo] }), workspace(id2, { conversations: [] })] });
  await writeFile(config.paths.workspacesFile, old);

  const before = await state.readState();
  assert.deepEqual(before.workspaces.map(t => t.conversations.map(c => c.id)), [["c1", "c2"], []]);
  assert.ok(!("todos" in before.workspaces[0]), "workspaces no longer have a todo list");

  await state.updateState(() => { });
  assert.equal(await readFile(backup, "utf8"), old, "the old file is kept before it is first written");
  const main = YAML.parse(await readFile(config.paths.workspacesFile, "utf8"));
  assert.deepEqual(Object.keys(main), ["workspaces"]);
  assert.deepEqual(main.workspaces[0], workspace(id1, {}), "without its conversations, and the todo list of older versions");
  const partOf = async (id: string, file: string) => YAML.parse(await readFile(path.join(config.getWorkspaceDir(id), file), "utf8"));
  assert.deepEqual((await partOf(id1, "conversations.yml")).conversations.map((c: { id: string }) => c.id), ["c1", "c2"]);
  assert.ok(!existsSync(path.join(config.getWorkspaceDir(id1), "todos.yml")));
  assert.deepEqual(await state.readState(), before, "reading what was written gives the same");

  //What readState gives is a copy
  (await state.readState()).workspaces[0].title = "changed";
  assert.equal((await state.readState()).workspaces[0].title, id1);

  //Moving a conversation rewrites both workspaces' conversations
  await state.updateState(s => {
    s.workspaces[1].conversations.push(s.workspaces[0].conversations.pop()!);
  });
  assert.deepEqual((await partOf(id2, "conversations.yml")).conversations.map((c: { id: string }) => c.id), ["c2"]);
  assert.deepEqual((await partOf(id1, "conversations.yml")).conversations.map((c: { id: string }) => c.id), ["c1"]);

  //A change of workspaces.yml by someone else is noticed
  const edited = YAML.parse(await readFile(config.paths.workspacesFile, "utf8"));
  edited.workspaces[0].title = "edited";
  await writeFile(config.paths.workspacesFile, YAML.stringify(edited));
  assert.equal((await state.readState()).workspaces[0].title, "edited");

  await writeFile(config.paths.workspacesFile, saved);
  await rm(backup);
});

test("the conversation log is self-contained and escapes what isn't rendered HTML", async () => {
  const { renderChatLog } = await import("../src/server/chatlog.ts");
  const workspaceId = state.newWorkspaceId();
  assert.equal(config.getConversationLogPath(workspaceId, "abc123"), path.join(home, "workspaces", workspaceId, "conversations", "abc123.html"));

  const conv = { id: "abc123", sessionId: "s-1", name: "Fix <b>it</b>", prompt: "", started: "2026-11-27T10:40:42.958Z", startFolder: "/x", cwd: "/x & y" };
  const html = renderChatLog({ title: "A <workspace>" }, conv, [
    { key: "1", role: "user", html: "hello" },
    { key: "2", role: "assistant", html: "<p>hi <code>there</code></p>" }
  ], new Date);
  assert.match(html, /<title>Fix &#60;b&#62;it&#60;\/b&#62;<\/title>/);
  assert.match(html, /<dd>A &#60;workspace&#62;<\/dd>/);
  assert.match(html, /<dd>\/x &#38; y<\/dd>/);
  assert.ok(!html.includes("Model"), "empty facts are left out");
  assert.match(html, /<div class="item user">hello<\/div>/);
  assert.match(html, /<div class="item assistant"><p>hi <code>there<\/code><\/p><\/div>/);
  assert.ok(!/<script|<link|src=|url\(/.test(html), "nothing is loaded from elsewhere");
});

test("access control", async () => {
  const token = await loadToken();
  assert.equal(await loadToken(), token, "the token is kept");
  const auth = new Auth(token, "127.0.0.1", 7775);
  const request = (headers: Record<string, string>) => ({ headers }) as IncomingMessage;

  assert.ok(auth.isOurs(request({ host: "127.0.0.1:7775" })));
  assert.ok(auth.isOurs(request({ host: "localhost:7775", origin: "http://localhost:7775" })));
  assert.ok(!auth.isOurs(request({ host: "evil.example:7775" })), "DNS rebinding");
  assert.ok(!auth.isOurs(request({ host: "127.0.0.1:7775", origin: "https://evil.example" })), "cross-site request");

  assert.ok(auth.isValidToken(token));
  assert.ok(!auth.isValidToken(""));
  assert.ok(!auth.isValidToken(token + "x"));
  assert.ok(auth.hasValidCookie(request({ cookie: `other=1; hooivork_token_7775=${token}` })));
  assert.ok(!auth.hasValidCookie(request({ cookie: "hooivork_token_7775=wrong" })));
  assert.ok(!auth.hasValidCookie(request({ cookie: `hooivork_token_7799=${token}` })), "another instance's cookie");
  assert.ok(!auth.hasValidCookie(request({})));
});

test("the terminals of older versions are dropped, and their logs deleted", async () => {
  const { mkdir, readFile, writeFile } = await import("node:fs/promises");
  const YAML = await import("yaml");
  const saved = await readFile(config.paths.workspacesFile, "utf8");
  const id = state.newWorkspaceId();
  const conv = (convId: string, extra: object) => ({ id: convId, sessionId: "", name: convId, prompt: "", started: "2026-01-01T00:00:00.000Z", startFolder: "/x", cwd: "/x", ...extra });
  await writeFile(config.paths.workspacesFile, YAML.stringify({ workspaces: [{ id, title: id, started: "2026-01-01T00:00:00.000Z", updated: "2026-01-01T00:00:00.000Z", folders: [] }] }));
  await mkdir(config.getWorkspaceDir(id), { recursive: true });
  await writeFile(path.join(config.getWorkspaceDir(id), "conversations.yml"), YAML.stringify({ conversations: [conv("c1", { type: "claude" }), conv("t1", { type: "terminal" }), conv("c2", {})] }));
  const logDir = path.join(config.getWorkspaceDir(id), "terminals", "t1");
  mkdirSync(logDir, { recursive: true });
  writeFileSync(path.join(logDir, "output.log"), "$ ls\n");

  const conversations = (await state.readState()).workspaces.find(w => w.id === id)!.conversations;
  assert.deepEqual(conversations.map(c => c.id), ["c1", "c2"]);
  assert.ok(conversations.every(c => !("type" in c)), "the type of a conversation is gone too");
  await state.removeTerminalLogs();
  assert.ok(!existsSync(path.join(config.getWorkspaceDir(id), "terminals")));

  await writeFile(config.paths.workspacesFile, saved);
});

test("the todo lists of older versions are deleted, and nothing else", async () => {
  const { mkdir, writeFile, readFile } = await import("node:fs/promises");
  //Also of a workspace that is no longer in workspaces.yml
  const dirs = [state.newWorkspaceId(), state.newWorkspaceId()].map(id => config.getWorkspaceDir(id));
  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "todos.yml"), "todos: []\n");
    await writeFile(path.join(dir, "conversations.yml"), "conversations: []\n");
  }
  await state.removeTodoLists();
  for (const dir of dirs) {
    assert.ok(!existsSync(path.join(dir, "todos.yml")));
    assert.equal(await readFile(path.join(dir, "conversations.yml"), "utf8"), "conversations: []\n");
  }
  await state.removeTodoLists(); //nothing left to delete
});

test("the YAML of conversations is the same as when it is made all at once", () => {
  const conversations = [
    { id: "a", name: "Plain", cwd: "/tmp", started: "2026-01-01T00:00:00.000Z" },
    { id: "b", name: "yes: # tricky", cwd: "/tmp", started: "2026-01-01T00:00:00.000Z", question: `Two\nlines, ${"and a long one ".repeat(20)}`, blockers: [{ id: "x", list: [] }] }
  ] as unknown as Parameters<typeof state.stringifyConversations>[0];
  assert.equal(state.stringifyConversations([]), YAML.stringify({ conversations: [] }));
  assert.equal(state.stringifyConversations(conversations), YAML.stringify({ conversations }));
  //Also from what it kept, after a change
  conversations[0].name = "Renamed";
  assert.equal(state.stringifyConversations(conversations), YAML.stringify({ conversations }));
});
