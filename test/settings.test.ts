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

test("settings default when there is no settings file", async () => {
  assert.deepEqual(await readSettings(), defaultSettings);
  assert.equal(defaultSettings.sendKey, "mod-enter");
});

test("settings are stored, and their change is announced", async () => {
  const announced: unknown[] = [];
  settingsEvents.on("changed", settings => announced.push(settings));
  assert.deepEqual(await updateSettings({ sendKey: "enter" }), { sendKey: "enter", collapseToolCalls: true });
  assert.deepEqual(await readSettings(), { sendKey: "enter", collapseToolCalls: true });
  assert.match(readFileSync(path.join(home, "settings.yml"), "utf8"), /sendKey: enter/);
  assert.deepEqual(announced, [{ sendKey: "enter", collapseToolCalls: true }]);
  assert.deepEqual(await updateSettings({ collapseToolCalls: false }), { sendKey: "enter", collapseToolCalls: false });
  assert.deepEqual(await updateSettings({ collapseToolCalls: true }), { sendKey: "enter", collapseToolCalls: true });
});

test("invalid values are refused, unknown settings ignored", async () => {
  await assert.rejects(updateSettings({ sendKey: "space" as "enter" }), /Invalid value for setting 'sendKey'/);
  await assert.rejects(updateSettings({ collapseToolCalls: "yes" as unknown as boolean }), /Invalid value for setting 'collapseToolCalls'/);
  assert.deepEqual(await updateSettings({ bogus: 1 } as object), { sendKey: "enter", collapseToolCalls: true });
  writeFileSync(path.join(home, "settings.yml"), "sendKey: nonsense\nbogus: 1\n");
  assert.deepEqual(await readSettings(), defaultSettings);
});
