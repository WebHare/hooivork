/* Tests for macros (see "Macros" in doc/settings.md): their templates, the setting, and running them through the API.
   They run against a temporary data folder */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { createAPI } = await import("../src/server/api.ts");
const { paths, setBaseUrl } = await import("../src/server/config.ts");
const { readSettings, updateSettings } = await import("../src/server/settings.ts");
const { expandMacro, getMacroError, getMacrosError, macroUsesText } = await import("../src/shared/macros.ts");
const { parseConversationUrl } = await import("../src/shared/links.ts");

/** The turns started through the API, instead of running Claude */
const startedTurns: Array<{ convId: string; prompt: string; model: string; permissionMode: string }> = [];

const api = createAPI({
  conversations: {
    interrupt() {}, isActive: () => false, moveToWorkspace() {}, getLive: () => ({ running: false, background: [], requests: [] }), hasRun: () => false,
    startTurn: (options: typeof startedTurns[number]) => void startedTurns.push(options)
  } as never,
  terminals: { killWorkspace() {} } as never
});

setBaseUrl("127.0.0.1", 7790);

const workspaceId = "11111111-2222-4333-8444-555555555555";
const macro = (name: string, prompt: string, id = workspaceId) => ({ name, workspaceId: id, prompt });

test("{{text}} is filled in once, and only a prompt that uses it takes a text", () => {
  const review = macro("review", "Review {{text}}, then {{ text }} again");
  assert.equal(expandMacro(review, { text: "the diff" }), "Review the diff, then the diff again");
  assert.equal(expandMacro(review, { text: "{{text}} $& $1" }), "Review {{text}} $& $1, then {{text}} $& $1 again", "what the text contains isn't expanded");
  assert.equal(expandMacro(review), "Review , then  again", "no text: empty");
  assert.ok(macroUsesText(review.prompt));

  const status = macro("status", "What is the status?");
  assert.ok(!macroUsesText(status.prompt));
  assert.equal(expandMacro(status), "What is the status?");
  assert.throws(() => expandMacro(status, { text: "extra" }), /doesn't take a text: its prompt has no \{\{text\}\}/);
});

test("a macro needs a valid name, unique case-insensitively, a workspace and a prompt with known parameters", () => {
  assert.equal(getMacroError(macro("review-2_x", "Review {{text}}")), "");
  assert.match(getMacroError(macro("", "x")), /needs a name/);
  assert.match(getMacroError(macro("-review", "x")), /can't be a macro's name/);
  assert.match(getMacroError(macro("has space", "x")), /can't be a macro's name/);
  assert.match(getMacroError(macro("x".repeat(65), "x")), /at most 64/);
  assert.match(getMacroError(macro("review", "x"), [macro("Review", "y")]), /already a macro named 'review'/);
  assert.match(getMacroError(macro("review", "x", "../etc")), /Choose the workspace/);
  assert.match(getMacroError(macro("review", "  ")), /needs a prompt/);
  assert.match(getMacroError(macro("review", "Review {{file}} and {{text}}")), /uses \{\{file\}\}: it can only use \{\{text\}\}/);
  assert.equal(getMacrosError([macro("a", "x"), macro("b", "y")]), "");
  assert.match(getMacrosError([macro("a", "x"), macro("A", "y")]), /already a macro named 'A'/);
});

test("the macros setting refuses an invalid macro with its reason, and drops invalid ones from the file", async () => {
  assert.deepEqual((await readSettings()).macros, []);
  await assert.rejects(updateSettings({ macros: [macro("ok", "x"), macro("bad name", "y")] }), /'bad name' can't be a macro's name/);
  await updateSettings({ macros: [macro("ok", "x")] });
  assert.deepEqual((await readSettings()).macros, [macro("ok", "x")]);

  //Edited by hand: the invalid and duplicate ones are left out, unknown properties too
  writeFileSync(paths.settings, JSON.stringify({ macros: [{ ...macro("ok", "x"), extra: 1 }, macro("OK", "dup"), macro("x", "{{nope}}"), "junk"] }));
  assert.deepEqual((await readSettings()).macros, [macro("ok", "x")]);
  await updateSettings({ macros: [] });
});

test("running a macro starts a conversation in its workspace, or adds a draft", async () => {
  await assert.rejects(api.runMacro({ name: "review" }), /no macros yet/);

  const id = await api.addWorkspace({ title: "Macros", folders: [{ type: "folder", value: home }] });
  await updateSettings({
    macros: [macro("review", "Review {{text}} carefully", id), macro("status", "What is the status?", id), macro("gone", "x")],
    newConversationModel: "last", newConversationPermissionMode: "plan"
  });
  await assert.rejects(api.runMacro({ name: "nope" }), /no macro named 'nope'\. The macros are: review, status, gone/);
  await assert.rejects(api.runMacro({ name: "gone" }), /workspace of macro 'gone' no longer exists/);
  await assert.rejects(api.runMacro({ name: "status", text: "extra" }), /doesn't take a text/);

  //Started right away, case-insensitively, with the title as a name of yours
  const started = await api.runMacro({ name: "Review", text: "the diff", title: "Review the diff" });
  assert.equal(started.workspaceId, id);
  assert.equal(started.draftId, "");
  assert.deepEqual(parseConversationUrl(started.link, "http://127.0.0.1:7790"), { workspaceId: id, convId: started.convId });
  const turn = startedTurns.at(-1)!;
  assert.equal(turn.convId, started.convId);
  assert.equal(turn.prompt, "Review the diff carefully");
  assert.equal(turn.model, "", "'last used' is a browser's: Claude Code's default");
  assert.equal(turn.permissionMode, "plan");
  const conv = (await api.listConversations({ workspaceId: id })).find(c => c.id === started.convId)!;
  assert.equal(conv.name, "Review the diff");
  assert.equal(conv.nameFromClaude, false);

  //Without a title Claude names it later
  const untitled = await api.runMacro({ name: "status" });
  assert.equal((await api.listConversations({ workspaceId: id })).find(c => c.id === untitled.convId)!.nameFromClaude, true);

  //As a draft: nothing starts, the draft has the prompt and the title
  const turns = startedTurns.length;
  const drafted = await api.runMacro({ name: "review", text: "the tests", title: "Tests", draft: true });
  assert.equal(startedTurns.length, turns);
  assert.equal(drafted.convId, "");
  const draft = (await api.getDrafts({ workspaceId: id }))[drafted.draftId];
  assert.equal(draft.text, "Review the tests carefully");
  assert.equal(draft.name, "Tests");
  assert.deepEqual(parseConversationUrl(drafted.link, "http://127.0.0.1:7790"), { workspaceId: id, convId: drafted.draftId.slice("new-".length) });
});
