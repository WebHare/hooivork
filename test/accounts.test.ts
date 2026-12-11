/* Tests for Claude accounts (accounts.ts, see "Accounts" in doc/settings.md): managing them, a workspace's choice, a
   conversation staying with its account's folder, and reading transcripts from the right folder. With the fake Claude,
   and transcripts written in Claude Code's own format into temporary configuration folders */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { eventually } from "./helpers.ts";
import { fakeClaude, init, resultMessage } from "./fakeclaude.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
const defaultDir = mkdtempSync(path.join(os.tmpdir(), "hooivork-default-"));
const workDir = path.join(mkdtempSync(path.join(os.tmpdir(), "hooivork-work-")), "claude-work");
after(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(defaultDir, { recursive: true, force: true });
  rmSync(path.dirname(workDir), { recursive: true, force: true });
});
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
process.env.CLAUDE_CONFIG_DIR = defaultDir; //the default account's folder, before claude.ts and the SDK are loaded

const { createAPI } = await import("../src/server/api.ts");
const { ConversationRunner } = await import("../src/server/conversations.ts");
const { inConfigDir } = await import("../src/server/accounts.ts");
const { getClaudeEnv, getPromptSuggestionEnv } = await import("../src/server/claude.ts");
const { readSettings, updateSettings } = await import("../src/server/settings.ts");
const { readState, getConversation, getWorkspace } = await import("../src/server/state.ts");
const { AccountUsage } = await import("../src/server/usage.ts");

const cwd = "/work/project";

/** Write a transcript into a configuration folder, returns its session id */
function writeTranscript(configDir: string, texts: string[]) {
  const sessionId = crypto.randomUUID();
  const folder = path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(folder, { recursive: true });
  let parentUuid: string | null = null;
  const lines = texts.map((text, idx) => {
    const uuid = crypto.randomUUID();
    const message = idx % 2 ? { role: "assistant", content: [{ type: "text", text }] } : { role: "user", content: text };
    const line = { parentUuid, isSidechain: false, sessionId, cwd, uuid, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, idx)).toISOString(), userType: "external", type: message.role, message, ...idx % 2 ? {} : { origin: { kind: "human" } } };
    parentUuid = uuid;
    return JSON.stringify(line);
  });
  writeFileSync(path.join(folder, `${sessionId}.jsonl`), lines.join("\n") + "\n");
  return sessionId;
}

const sessionOf = new Map<string, string>();
const claude = fakeClaude(async function* (turn) {
  yield init(sessionOf.get(turn.prompt) ?? crypto.randomUUID(), cwd);
  yield resultMessage(false, "done");
});
const runner = new ConversationRunner({ query: claude.query, stopGraceMs: 50 });
const api = createAPI({ conversations: runner });

test("an account is a configuration folder: added (and created), changed and removed, but not while a workspace uses it", async () => {
  await assert.rejects(api.addAccount({ title: "Work", configDir: "relative/folder" }), /absolute path/);
  await assert.rejects(api.addAccount({ title: "", configDir: workDir }), /needs a title/);
  await assert.rejects(api.addAccount({ title: "Default again", configDir: defaultDir }), /folder of the default account/);
  await assert.rejects(api.updateSettings({ accounts: [] }), /addAccount/);

  const id = await api.addAccount({ title: "Work", configDir: workDir + "/" });
  assert.ok(existsSync(workDir), "its folder is created");
  assert.deepEqual((await readSettings()).accounts, [{ id, title: "Work", configDir: workDir }]);
  await assert.rejects(api.addAccount({ title: "Work too", configDir: workDir }), /folder of account 'Work' already/);

  const workspaceId = await api.addWorkspace({ title: "Uses work", folders: [{ type: "folder", value: home }], account: id });
  assert.equal((await api.getWorkspace({ workspaceId })).account, id);
  await assert.rejects(api.removeAccount({ id }), /used by workspace 'Uses work'/);
  await assert.rejects(api.updateWorkspace({ workspaceId, title: "Uses work", folders: [{ type: "folder", value: home }], account: "0123456789ab" }), /Unknown Claude account/);

  await api.updateAccount({ id, title: "Work BV", configDir: workDir });
  assert.equal((await readSettings()).accounts[0].title, "Work BV");

  await api.updateWorkspace({ workspaceId, title: "Uses work", folders: [{ type: "folder", value: home }], account: "" });
  assert.equal(getWorkspace(await readState(), workspaceId).account, undefined, "the default account isn't stored");
  await api.removeAccount({ id });
  assert.deepEqual((await readSettings()).accounts, []);
  assert.ok(existsSync(workDir), "its folder stays");
});

test("a conversation runs with its workspace's account, and stays with that folder when the workspace switches", async () => {
  const id = await api.addAccount({ title: "Work", configDir: workDir });
  const workspaceId = await api.addWorkspace({ title: "Work workspace", folders: [{ type: "folder", value: home }], account: id });

  const convId = await api.startConversation({ workspaceId, prompt: "hello" });
  await eventually(async () => assert.equal(runner.getLive(convId).running, false));
  assert.equal(claude.turns[0].options.env?.CLAUDE_CONFIG_DIR, workDir, "Claude Code gets the account's folder");
  assert.equal(getConversation(await readState(), workspaceId, convId).claudeConfigDir, workDir);
  assert.equal((await api.listConversations({ workspaceId })).find(c => c.id === convId)?.account, id);

  //The workspace switches to the default account: the conversation stays with its folder, a new one doesn't get it
  await api.updateWorkspace({ workspaceId, title: "Work workspace", folders: [{ type: "folder", value: home }], account: "" });
  await api.sendMessage({ workspaceId, convId, text: "more" });
  await eventually(async () => assert.equal(runner.getLive(convId).running, false));
  assert.equal(claude.turns.at(-1)!.options.env?.CLAUDE_CONFIG_DIR, workDir);
  const other = await api.startConversation({ workspaceId, prompt: "other" });
  await eventually(async () => assert.equal(runner.getLive(other).running, false));
  assert.equal(claude.turns.at(-1)!.options.env?.CLAUDE_CONFIG_DIR, defaultDir, "the default account's folder, as Hooivork was started with");
  assert.equal(getConversation(await readState(), workspaceId, other).claudeConfigDir, undefined);
});

test("the chat of a conversation is read from its account's folder, also while another account's is read", async () => {
  const id = (await readSettings()).accounts[0].id;
  const workspaceId = await api.addWorkspace({ title: "Transcripts", folders: [{ type: "folder", value: home }], account: id });
  const workSession = writeTranscript(workDir, ["work question", "work answer"]);
  const defaultSession = writeTranscript(defaultDir, ["default question", "default answer"]);
  sessionOf.set("in work", workSession);
  sessionOf.set("in default", defaultSession);

  const workConv = await api.startConversation({ workspaceId, prompt: "in work" });
  await api.updateWorkspace({ workspaceId, title: "Transcripts", folders: [{ type: "folder", value: home }], account: "" });
  const defaultConv = await api.startConversation({ workspaceId, prompt: "in default" });
  await eventually(async () => assert.equal(runner.getLive(workConv).running || runner.getLive(defaultConv).running, false));

  const texts = (chat: Awaited<ReturnType<typeof api.getChat>>) => chat.items.map(item => item.html.replace(/<\/?p>\n?/g, ""));
  //Both at once, a few times: each reads its own folder
  for (let round = 0; round < 5; ++round) {
    const [work, other] = await Promise.all([api.getChat({ workspaceId, convId: workConv }), api.getChat({ workspaceId, convId: defaultConv })]);
    assert.deepEqual(texts(work), ["work question", "work answer"]);
    assert.deepEqual(texts(other), ["default question", "default answer"]);
  }
  assert.equal(process.env.CLAUDE_CONFIG_DIR, defaultDir, "the folder Hooivork was started with is set again");

  //A fork is a copy in the same folder, and the fork stays with it
  const workChat = await api.getChat({ workspaceId, convId: workConv });
  const forkId = await api.forkConversation({ workspaceId, convId: workConv, messageId: workChat.items.find(item => item.messageId)!.messageId! });
  assert.equal(getConversation(await readState(), workspaceId, forkId).claudeConfigDir, workDir);
});

test("inConfigDir lets callers for the same folder run together, and others wait their turn", async () => {
  const seen: string[] = [];
  const release: Array<() => void> = [];
  const hold = (dir: string | undefined, name: string) => inConfigDir(dir, async () => {
    seen.push(`${name}:${process.env.CLAUDE_CONFIG_DIR}`);
    await new Promise<void>(resolve => release.push(resolve));
    seen.push(`${name} done:${process.env.CLAUDE_CONFIG_DIR}`);
  });
  const a = hold("/a", "a1");
  const b = hold("/b", "b");
  const a2 = hold("/a", "a2"); //waits behind b: no overtaking
  await eventually(async () => assert.deepEqual(seen, ["a1:/a"]));
  release.shift()!();
  await eventually(async () => assert.deepEqual(seen.slice(1), ["a1 done:/a", "b:/b"]));
  release.shift()!();
  await eventually(async () => assert.deepEqual(seen.slice(3), ["b done:/b", "a2:/a"]));
  release.shift()!();
  await Promise.all([a, b, a2]);
  assert.equal(process.env.CLAUDE_CONFIG_DIR, defaultDir);
  assert.equal(getClaudeEnv().CLAUDE_CONFIG_DIR, defaultDir);
  assert.equal(getClaudeEnv("/x").CLAUDE_CONFIG_DIR, "/x");
});

test("the usage is kept per account, following the accounts in the settings", async () => {
  const fetched: Array<string | undefined> = [];
  const usage = new AccountUsage({ fetchFor: async dir => {
    fetched.push(dir);
    return { rate_limits_available: true, subscription_type: dir ? "team" : "max", rate_limits: { five_hour: { utilization: dir ? 70 : 10 } } };
  } });
  const changed: string[] = [];
  usage.on("changed", (account: string) => changed.push(account));
  await usage.start();
  const id = (await readSettings()).accounts[0].id;
  await eventually(async () => assert.deepEqual(Object.keys(usage.current()).sort(), ["", id].sort()));
  await eventually(async () => assert.deepEqual([usage.current()[""]?.subscription, usage.current()[id]?.subscription], ["max", "team"]));
  assert.deepEqual(fetched.sort(), [undefined, workDir].sort());
  assert.equal((await usage.refresh(id))?.windows[0].percent, 70);
  assert.equal(await usage.refresh("unknown"), null);

  const second = await api.addAccount({ title: "Personal", configDir: path.join(path.dirname(workDir), "personal") });
  await eventually(async () => assert.ok(usage.current()[second]));
  await updateSettings({ accounts: (await readSettings()).accounts.filter(a => a.id !== second) });
  await eventually(async () => assert.equal(usage.current()[second], undefined));
  assert.ok(changed.includes(id));
  usage.stop();
});

test("Prompt suggestions are turned on for Claude Code, unless the account's settings turn them off", () => {
  const saved = process.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION;
  delete process.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION;
  try {
    const dir = mkdtempSync(path.join(os.tmpdir(), "hooivork-suggest-"));
    assert.deepEqual(getPromptSuggestionEnv(dir), { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "true" }, "no settings.json");
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ promptSuggestionEnabled: true }));
    assert.deepEqual(getPromptSuggestionEnv(dir), { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "true" });
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ promptSuggestionEnabled: false }));
    assert.deepEqual(getPromptSuggestionEnv(dir), {}, "turned off in the settings");
    writeFileSync(path.join(dir, "settings.json"), "{ not json");
    assert.deepEqual(getPromptSuggestionEnv(dir), { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "true" }, "unreadable settings");
    process.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION = "false";
    assert.deepEqual(getPromptSuggestionEnv(dir), { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "false" }, "the user's own variable is passed on");
    rmSync(dir, { recursive: true, force: true });
  } finally {
    if (saved === undefined)
      delete process.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION;
    else
      process.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION = saved;
  }
});
