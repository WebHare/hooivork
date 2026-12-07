/* Tests for the global settings (server/settings.ts), against a temporary data folder */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { readSettings, updateSettings, settingsEvents, defaultSettings } = await import("../src/server/settings.ts");
const { chooseEditor, editorUrl } = await import("../src/shared/editors.ts");

test("settings default when there is no settings file", async () => {
  assert.deepEqual(await readSettings(), defaultSettings);
  assert.equal(defaultSettings.sendKey, "mod-enter");
});

test("settings are stored, and their change is announced", async () => {
  const announced: unknown[] = [];
  settingsEvents.on("changed", settings => announced.push(settings));
  assert.deepEqual(await updateSettings({ sendKey: "enter" }), { ...defaultSettings, sendKey: "enter", collapseToolCalls: true });
  assert.deepEqual(await readSettings(), { ...defaultSettings, sendKey: "enter", collapseToolCalls: true });
  assert.match(readFileSync(path.join(home, "settings.yml"), "utf8"), /sendKey: enter/);
  assert.deepEqual(announced, [{ ...defaultSettings, sendKey: "enter", collapseToolCalls: true }]);
  assert.deepEqual(await updateSettings({ collapseToolCalls: false }), { ...defaultSettings, sendKey: "enter", collapseToolCalls: false });
  assert.deepEqual(await updateSettings({ collapseToolCalls: true }), { ...defaultSettings, sendKey: "enter", collapseToolCalls: true });
});

test("invalid values are refused, unknown settings ignored", async () => {
  await assert.rejects(updateSettings({ sendKey: "space" as "enter" }), /Invalid value for setting 'sendKey'/);
  await assert.rejects(updateSettings({ collapseToolCalls: "yes" as unknown as boolean }), /Invalid value for setting 'collapseToolCalls'/);
  assert.deepEqual(await updateSettings({ bogus: 1 } as object), { ...defaultSettings, sendKey: "enter", collapseToolCalls: true });
  writeFileSync(path.join(home, "settings.yml"), "sendKey: nonsense\nbogus: 1\n");
  assert.deepEqual(await readSettings(), defaultSettings);
});

test("the blocker settings are whole numbers in their range, and a known model", async () => {
  assert.equal((await updateSettings({ blockerMaxChecks: 10, blockerMaxInterval: 60, blockerModel: "sonnet" })).blockerMaxChecks, 10);
  assert.deepEqual(await readSettings(), { ...defaultSettings, blockerMaxChecks: 10, blockerMaxInterval: 60, blockerModel: "sonnet" });
  await assert.rejects(updateSettings({ blockerMaxChecks: 0 }), /Invalid value for setting 'blockerMaxChecks'/);
  await assert.rejects(updateSettings({ blockerMaxChecks: 2.5 }), /Invalid value/);
  await assert.rejects(updateSettings({ blockerMaxInterval: 4 }), /Invalid value for setting 'blockerMaxInterval'/);
  await assert.rejects(updateSettings({ blockerModel: "gpt" as "haiku" }), /Invalid value for setting 'blockerModel'/);
});

test("the editor setting is an editor's id, and old values are read as the editors of their plugins", async () => {
  assert.equal(defaultSettings.editor, "");
  assert.equal((await updateSettings({ editor: "nova:nova" })).editor, "nova:nova");
  assert.equal((await readSettings()).editor, "nova:nova");
  assert.equal((await updateSettings({ editor: "" })).editor, "");
  await assert.rejects(updateSettings({ editor: "emacs" }), /Invalid value for setting 'editor'/);
  await assert.rejects(updateSettings({ editor: 12 as unknown as string }), /Invalid value for setting 'editor'/);

  writeFileSync(path.join(home, "settings.yml"), "editor: nova\n");
  assert.equal((await readSettings()).editor, "nova:nova");
  writeFileSync(path.join(home, "settings.yml"), "editor: vscode\n");
  assert.equal((await readSettings()).editor, "vscode:vscode");
});

test("the editor is the one of the setting, otherwise the first, and its URL is made from its template", () => {
  const vscode = { id: "vscode:vscode", title: "VS Code", url: "vscode://file{path}", lineUrl: "vscode://file{path}:{line}" };
  const nova = { id: "nova:nova", title: "Nova", url: "nova://open?path={pathParam}", lineUrl: "nova://open?path={pathParam}&line={line}" };
  assert.equal(chooseEditor([vscode, nova], "nova:nova"), nova);
  assert.equal(chooseEditor([vscode, nova], ""), vscode);
  assert.equal(chooseEditor([nova], "vscode:vscode"), nova, "a disabled editor's choice falls back to the one there is");
  assert.equal(chooseEditor([], "vscode:vscode"), null);

  assert.equal(editorUrl(vscode, "/a b/c.ts", 12), "vscode://file/a%20b/c.ts:12");
  assert.equal(editorUrl(vscode, "/a/c.ts"), "vscode://file/a/c.ts");
  assert.equal(editorUrl(nova, "/a b/c&d.ts", 12), "nova://open?path=%2Fa%20b%2Fc%26d.ts&line=12");
  assert.equal(editorUrl(nova, "/a/c.ts"), "nova://open?path=%2Fa%2Fc.ts");
});

test("the listeners are valid addresses, each once, stored normalized", async () => {
  assert.deepEqual(defaultSettings.listeners, []);
  const listeners = [{ host: "127.0.0.2", port: 7800 }, { host: "arnold.example.ts.net", port: 7801 }, { host: "fd7a::1", port: 7802 }];
  assert.deepEqual((await updateSettings({ listeners })).listeners, listeners);
  assert.deepEqual((await readSettings()).listeners, listeners);
  await assert.rejects(updateSettings({ listeners: [{ host: "0.0.0.0", port: 7800 }] }), /Invalid value for setting 'listeners'/);
  await assert.rejects(updateSettings({ listeners: [{ host: "::", port: 7800 }] }), /Invalid value/);
  await assert.rejects(updateSettings({ listeners: [{ host: "a b", port: 7800 }] }), /Invalid value/);
  await assert.rejects(updateSettings({ listeners: [{ host: "localhost", port: 70000 }] }), /Invalid value/);
  await assert.rejects(updateSettings({ listeners: [{ host: "Localhost", port: 7800 }] }), /Invalid value/, "not normalized");
  await assert.rejects(updateSettings({ listeners: [{ host: "localhost", port: 7800 }, { host: "localhost", port: 7800 }] }), /Invalid value/, "twice");
  await assert.rejects(updateSettings({ listeners: "localhost:7800" as unknown as [] }), /Invalid value/);

  //In the file, invalid ones and doubles are left out
  writeFileSync(path.join(home, "settings.yml"), "listeners:\n  - { host: Arnold.Local, port: 7800 }\n  - { host: arnold.local, port: 7800 }\n  - { host: 0.0.0.0, port: 7801 }\n  - { host: '[::1]', port: 7802 }\n  - nonsense\n");
  assert.deepEqual((await readSettings()).listeners, [{ host: "arnold.local", port: 7800 }, { host: "::1", port: 7802 }]);
  await updateSettings({ listeners: [] });
});

test("the tools for blocker checks are MCP tool names, each once", async () => {
  assert.deepEqual((await updateSettings({ blockerTools: ["mcp__GitLab__get_work_item", "mcp__claude_ai_Gmail__search_threads"] })).blockerTools, ["mcp__GitLab__get_work_item", "mcp__claude_ai_Gmail__search_threads"]);
  await assert.rejects(updateSettings({ blockerTools: ["Bash"] }), /Invalid value/);
  await assert.rejects(updateSettings({ blockerTools: ["mcp__GitLab__x", "mcp__GitLab__x"] }), /Invalid value/);
  await assert.rejects(updateSettings({ blockerTools: "mcp__GitLab__x" as never }), /Invalid value/);
  await updateSettings({ blockerTools: [] });
});

test("the settings for new conversations are 'last', Claude Code's default, or one of the choices", async () => {
  assert.equal(defaultSettings.newConversationModel, "last");
  assert.equal(defaultSettings.newConversationPermissionMode, "last");
  const updated = await updateSettings({ newConversationModel: "sonnet", newConversationPermissionMode: "" });
  assert.equal(updated.newConversationModel, "sonnet");
  assert.equal(updated.newConversationPermissionMode, "");
  assert.equal((await updateSettings({ newConversationPermissionMode: "plan" })).newConversationPermissionMode, "plan");
  assert.equal((await updateSettings({ newConversationModel: "last" })).newConversationModel, "last");
  await assert.rejects(updateSettings({ newConversationModel: "gpt" }), /Invalid value for setting 'newConversationModel'/);
  await assert.rejects(updateSettings({ newConversationPermissionMode: "anything" }), /Invalid value for setting 'newConversationPermissionMode'/);
  writeFileSync(path.join(home, "settings.yml"), "newConversationModel: gpt\nnewConversationPermissionMode: 3\n");
  const read = await readSettings();
  assert.equal(read.newConversationModel, "last");
  assert.equal(read.newConversationPermissionMode, "last");
});
