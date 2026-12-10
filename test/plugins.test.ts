/* Tests for enabling plugins and their settings (server/plugins.ts), workspace actions and the VS Code plugin. They run
   against a temporary data folder */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { formatCommand, parseCommand } from "../src/shared/commandline.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const plugins = await import("../src/server/plugins.ts");
const { createAPI } = await import("../src/server/api.ts");
const { ensureExtension, extensionBuild, extensionId, installExtension, slugify, updateWorkspaceFile, vsixPath, writeWorkspaceFile } = await import("../src/plugins/vscode/index.ts");

const api = createAPI({ conversations: {} as never, terminals: {} as never });

test("commands are edited as one line, with quotes around arguments with spaces", () => {
  assert.deepEqual(parseCommand(`open -a "Visual Studio Code"`), ["open", "-a", "Visual Studio Code"]);
  assert.deepEqual(parseCommand(` /bin/runkit  '@my server' wh `), ["/bin/runkit", "@my server", "wh"]);
  assert.deepEqual(parseCommand(""), []);
  for (const args of [["open", "-a", "Visual Studio Code"], ["say", "it's quoted"], ["echo", "don't"], ["x", ""]])
    assert.deepEqual(parseCommand(formatCommand(args)), args);
});

test("without plugins.yml, the plugins of config.yml are enabled", async () => {
  await plugins.loadPlugins({ port: 0, host: "", plugins: { vscode: { command: ["code"] } } });
  const list = await plugins.listPlugins();
  assert.deepEqual(list.map(p => p.name).sort(), ["nova", "vscode", "webhare"]);
  const vscode = list.find(p => p.name === "vscode")!;
  assert.equal(vscode.enabled, true);
  assert.deepEqual(vscode.settings, { command: ["code"] });
  assert.deepEqual(vscode.workspaceActions, [{ id: "vscode:open", title: "Open in VS Code", toolbar: true }]);
  assert.equal(list.find(p => p.name === "webhare")!.enabled, false);
  assert.ok(!plugins.getWorkFolderTypes().some(t => t.type.startsWith("webhare:")));
});

test("plugins are enabled and get their settings in plugins.yml, and apply right away", async () => {
  let changes = 0;
  plugins.pluginEvents.on("changed", () => ++changes);
  await plugins.updatePlugin("webhare", { enabled: true, settings: { command: ["/bin/runkit", "@x", "wh"] } });
  assert.ok(plugins.getWorkFolderTypes().some(t => t.type === "webhare:module"));
  assert.match(readFileSync(path.join(home, "plugins.yml"), "utf8"), /runkit/);

  await plugins.updatePlugin("webhare", { enabled: false });
  assert.ok(!plugins.getWorkFolderTypes().some(t => t.type === "webhare:module"));
  const webhare = (await plugins.listPlugins()).find(p => p.name === "webhare")!;
  assert.deepEqual(webhare.settings, { command: ["/bin/runkit", "@x", "wh"] }, "settings stay while it's disabled");
  assert.equal(webhare.settingFields[0].key, "command");

  await assert.rejects(plugins.updatePlugin("nonsense", { enabled: true }), /Unknown plugin/);
  await assert.rejects(plugins.updatePlugin("vscode", { settings: [] as never }), /Invalid plugin settings/);
  assert.equal(changes, 2);

  //plugins.yml wins over config.yml from now on
  await plugins.loadPlugins({ port: 0, host: "", plugins: {} });
  assert.equal((await plugins.listPlugins()).find(p => p.name === "vscode")!.enabled, true);
});

test("plugins add editors while they are enabled, known as <plugin>:<id>", async () => {
  await plugins.updatePlugin("nova", { enabled: false });
  await plugins.updatePlugin("vscode", { enabled: true });
  let list = await plugins.listPlugins();
  assert.deepEqual(list.find(p => p.name === "vscode")!.editors, [{ id: "vscode:vscode", title: "VS Code", url: "vscode://file{path}", lineUrl: "vscode://file{path}:{line}" }]);
  assert.deepEqual(list.find(p => p.name === "nova")!.editors, [], "a disabled plugin adds no editor");
  assert.deepEqual(list.find(p => p.name === "webhare")!.editors, []);

  await plugins.updatePlugin("nova", { enabled: true });
  list = await plugins.listPlugins();
  const nova = list.find(p => p.name === "nova")!;
  assert.deepEqual(nova.editors, [{ id: "nova:nova", title: "Nova", url: "nova://open?path={pathParam}", lineUrl: "nova://open?path={pathParam}&line={line}" }]);
  assert.deepEqual(nova.settingFields, [], "Nova has no settings");
  assert.deepEqual(nova.workspaceActions, []);
  await plugins.updatePlugin("nova", { enabled: false });
});

test("the VS Code workspace file lists the folders in order, and keeps what else is in it", async () => {
  assert.equal(slugify("Fix the Frobnicator: café edition!"), "fix-the-frobnicator-cafe-edition");
  assert.equal(slugify("!!!"), "workspace");

  const dir = path.join(home, "vscode-test");
  mkdirSync(dir);
  const file = await writeWorkspaceFile(dir, "My work", ["/a", "/b/c"]);
  assert.equal(file, path.join(dir, "my-work.code-workspace"));
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { folders: [{ path: "/a" }, { path: "/b/c" }] });

  writeFileSync(file, JSON.stringify({ folders: [], settings: { "editor.tabSize": 2 } }));
  const renamed = await writeWorkspaceFile(dir, "Renamed", ["/b/c", "/a"]);
  assert.deepEqual(readdirSync(dir), ["renamed.code-workspace"], "the file of the old title is renamed");
  assert.deepEqual(JSON.parse(readFileSync(renamed, "utf8")), { folders: [{ path: "/b/c" }, { path: "/a" }], settings: { "editor.tabSize": 2 } });

  writeFileSync(renamed, "{ // a comment\n}");
  await assert.rejects(writeWorkspaceFile(dir, "Renamed", ["/a"]), /isn't plain JSON/);
});

test("a workspace action gets the workspace's folders and a folder of its own", async () => {
  const project = path.join(home, "project"), docs = path.join(home, "docs");
  mkdirSync(project);
  mkdirSync(docs);
  const opened = path.join(home, "opened.txt");
  //Stands in for VS Code: writes down which file it was asked to open ($0, the argument added after the command)
  await plugins.updatePlugin("vscode", { enabled: true, settings: { command: ["/bin/sh", "-c", `printf %s "$0" > '${opened}'`] } });
  //A WebHare module folder that can't be resolved: there is no wh
  await plugins.updatePlugin("webhare", { enabled: true, settings: { command: ["/nonexistent/wh"] } });
  const id = await api.addWorkspace({ title: "Two folders", folders: [{ type: "folder", value: project }, { type: "webhare:module", value: "gone" }, { type: "folder", value: docs }] });

  await api.runWorkspaceAction({ workspaceId: id, actionId: "vscode:open" });
  const file = readFileSync(opened, "utf8");
  assert.equal(file, path.join(home, "workspaces", id, "vscode", "two-folders.code-workspace"));
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).folders, [{ path: project }, { path: docs }], "a folder that can't be resolved is left out");

  await assert.rejects(api.runWorkspaceAction({ workspaceId: id, actionId: "vscode:nope" }), /Unknown workspace action/);
  await plugins.updatePlugin("vscode", { settings: { command: ["/nonexistent/code"] } });
  await assert.rejects(api.runWorkspaceAction({ workspaceId: id, actionId: "vscode:open" }), /Cannot start VS Code/);
  await plugins.updatePlugin("vscode", { enabled: false });
  await assert.rejects(api.runWorkspaceAction({ workspaceId: id, actionId: "vscode:open" }), /is its plugin enabled/);
  assert.ok(existsSync(file));
});

test("a change of a workspace's folders updates its VS Code workspace file, if there is one", async () => {
  const one = path.join(home, "follow-one"), two = path.join(home, "follow-two");
  mkdirSync(one);
  mkdirSync(two);
  await plugins.updatePlugin("vscode", { enabled: true, settings: { command: ["/usr/bin/true"], installExtension: false } });
  const id = await api.addWorkspace({ title: "Follow me", folders: [{ type: "folder", value: one }] });
  const dir = path.join(home, "workspaces", id, "vscode");

  //Never opened in VS Code: no file is made
  await api.updateWorkspace({ workspaceId: id, title: "Follow me", folders: [{ type: "folder", value: one }, { type: "folder", value: two }] });
  assert.ok(!existsSync(dir));

  await api.runWorkspaceAction({ workspaceId: id, actionId: "vscode:open" });
  const file = path.join(dir, "follow-me.code-workspace");
  writeFileSync(file, JSON.stringify({ folders: [{ path: one }, { path: two }], settings: { "editor.tabSize": 2 } }));

  //Renamed, and the folders swapped: the file keeps its name (an open window has it), with the new folders
  await api.updateWorkspace({ workspaceId: id, title: "Renamed", folders: [{ type: "folder", value: two }, { type: "folder", value: one }] });
  assert.deepEqual(readdirSync(dir), ["follow-me.code-workspace"]);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { folders: [{ path: two }, { path: one }], settings: { "editor.tabSize": 2 } });

  //Not written again when the folders are the same, nor emptied when none can be resolved
  assert.equal(await updateWorkspaceFile(dir, [two, one]), null);
  assert.equal(await updateWorkspaceFile(dir, []), null);
  assert.equal(await updateWorkspaceFile(path.join(home, "nowhere"), [one]), null);

  //A file that isn't plain JSON stays as it is, and the change of the workspace still stands
  writeFileSync(file, "{ // a comment\n}");
  await api.updateWorkspace({ workspaceId: id, title: "Renamed", folders: [{ type: "folder", value: one }] });
  assert.equal(readFileSync(file, "utf8"), "{ // a comment\n}");
  await plugins.updatePlugin("vscode", { enabled: false });
});

test("the VS Code plugin installs its extension only when VS Code doesn't have this version", async () => {
  //A fake VS Code CLI: lists what's in its "installed" file, and logs every call
  const dir = mkdtempSync(path.join(home, "fakecode-"));
  const cli = path.join(dir, "code");
  writeFileSync(cli, `#!/bin/sh\necho "$@" >> "${dir}/calls"\nif [ "$1" = "--list-extensions" ]; then cat "${dir}/installed" 2>/dev/null; fi\n`, { mode: 0o755 });
  const calls = () => existsSync(path.join(dir, "calls")) ? readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n") : [];

  writeFileSync(path.join(dir, "installed"), `ms-python.python@1.0.0\n${extensionId}@0.9.0\n`);
  assert.equal(await ensureExtension([cli], "/x/hooivork.vsix", "1.0.0"), true);
  assert.deepEqual(calls(), ["--list-extensions --show-versions", "--install-extension /x/hooivork.vsix --force"]);

  //Known to be installed now: not even asked again
  assert.equal(await ensureExtension([cli], "/x/hooivork.vsix", "1.0.0"), false);
  assert.equal(calls().length, 2);

  //Another CLI (eg. another editor) that has it already (the case of the id doesn't matter)
  const other = path.join(dir, "other");
  writeFileSync(other, readFileSync(cli, "utf8"), { mode: 0o755 });
  writeFileSync(path.join(dir, "installed"), "WebHare.hooivork-vscode@1.0.0\n");
  assert.equal(await ensureExtension([other], "/x/hooivork.vsix", "1.0.0"), false);
  assert.deepEqual(calls().slice(2), ["--list-extensions --show-versions"]);

  await assert.rejects(ensureExtension([path.join(dir, "missing")], "/x/hooivork.vsix", "1.0.0"), /failed/);
});

test("the VS Code plugin's settings page has a button that installs its extension again, also when VS Code has it", async () => {
  const dir = mkdtempSync(path.join(home, "fakecode-"));
  const cli = path.join(dir, "code");
  writeFileSync(cli, `#!/bin/sh\necho "$@" >> "${dir}/calls"\nif [ "$1" = "--list-extensions" ]; then echo "${extensionId}@2.0.0"; fi\n`, { mode: 0o755 });
  const calls = () => existsSync(path.join(dir, "calls")) ? readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n") : [];

  await installExtension([cli], "/x/hooivork.vsix", "2.0.0");
  assert.deepEqual(calls(), ["--install-extension /x/hooivork.vsix --force"], "installed without asking what VS Code has");
  assert.equal(await ensureExtension([cli], "/x/hooivork.vsix", "2.0.0"), false);
  assert.equal(calls().length, 1, "known to be installed now");

  await plugins.updatePlugin("vscode", { enabled: true, settings: { cli: [cli] } });
  const vscode = (await plugins.listPlugins()).find(p => p.name === "vscode")!;
  assert.deepEqual(vscode.settingsActions.map(a => ({ id: a.id, title: a.title })), [{ id: "vscode:reinstall", title: "Reinstall the extension in VS Code" }]);
  assert.ok(vscode.settingsActions[0].hint);

  //In a checkout it builds the .vsix first: here with a stand-in that only records it was asked
  extensionBuild.command = [process.execPath, "-e", `require("fs").appendFileSync(${JSON.stringify(path.join(dir, "calls"))}, "build\\n")`];
  if (existsSync(vsixPath)) { //a built checkout
    const { message } = await api.runSettingsAction({ actionId: "vscode:reinstall" });
    assert.match(message, /^Built and installed version .* Reload Window/);
    assert.equal(calls().at(-2), "build", "built it first");
    assert.equal(calls().at(-1), `--install-extension ${vsixPath} --force`);
  } else {
    await assert.rejects(api.runSettingsAction({ actionId: "vscode:reinstall" }), /npm run build:vsix/);
  }
  extensionBuild.command = [process.execPath, "-e", "console.error('it broke'); process.exit(1)"];
  await assert.rejects(api.runSettingsAction({ actionId: "vscode:reinstall" }), /Building the extension .* failed: it broke/s);

  await assert.rejects(api.runSettingsAction({ actionId: "vscode:nope" }), /Unknown settings action/);
  await plugins.updatePlugin("vscode", { enabled: false });
  await assert.rejects(api.runSettingsAction({ actionId: "vscode:reinstall" }), /is its plugin enabled/);
  assert.deepEqual((await plugins.listPlugins()).find(p => p.name === "vscode")!.settingsActions, []);
});

test("Open in Terminal needs a primary folder that resolves (the folder itself is not opened in a test)", async () => {
  await plugins.updatePlugin("webhare", { enabled: true, settings: { command: ["/nonexistent/wh"] } });
  const gone = await api.addWorkspace({ title: "Gone", folders: [{ type: "webhare:module", value: "gone" }] });
  await assert.rejects(api.openWorkspaceInTerminal({ workspaceId: gone }), /'wh getmoduledir gone' failed/);
  await plugins.updatePlugin("webhare", { enabled: false });
});

test("the YAML settings of a VS Code workspace are merged into its file, and only valid YAML is applied", async () => {
  const { parseSettingsYaml } = await import("../src/shared/settingsyaml.ts");
  assert.deepEqual(parseSettingsYaml("editor.tabSize: 2\nfiles.autoSave: afterDelay"), { settings: { "editor.tabSize": 2, "files.autoSave": "afterDelay" } });
  assert.deepEqual(parseSettingsYaml("  \n# only a comment\n"), { settings: {} });
  assert.match(parseSettingsYaml("editor.tabSize: [").error ?? "", /^Not valid YAML: /);
  assert.match(parseSettingsYaml("- one\n- two").error ?? "", /^Not valid settings/);

  //Merged: each setting replaces the same one in the file, the others stay
  const dir = path.join(home, "yaml-merge");
  mkdirSync(dir);
  const file = await writeWorkspaceFile(dir, "Merged", ["/a"], {});
  writeFileSync(file, JSON.stringify({ folders: [{ path: "/a" }], settings: { "editor.tabSize": 4, "workbench.colorTheme": "Dark" } }));
  await writeWorkspaceFile(dir, "Merged", ["/a"], { "editor.tabSize": 2, "files.autoSave": "afterDelay" });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).settings, { "editor.tabSize": 2, "workbench.colorTheme": "Dark", "files.autoSave": "afterDelay" });

  //Opening: invalid YAML warns and doesn't touch the settings, valid YAML is applied
  const project = path.join(home, "yaml-project");
  mkdirSync(project);
  const opened = path.join(home, "yaml-opened.txt");
  await plugins.updatePlugin("vscode", { enabled: true, settings: { command: ["/bin/sh", "-c", `printf %s "$0" > '${opened}'`], installExtension: false, workspaceSettings: "editor.tabSize: [" } });
  const id = await api.addWorkspace({ title: "Yaml settings", folders: [{ type: "folder", value: project }] });
  await assert.rejects(api.runWorkspaceAction({ workspaceId: id, actionId: "vscode:open" }), /Opened in VS Code, but the settings weren't applied\. Not valid YAML/);
  const workspaceFile = readFileSync(opened, "utf8");
  assert.equal(JSON.parse(readFileSync(workspaceFile, "utf8")).settings, undefined, "invalid: nothing applied");
  assert.deepEqual(JSON.parse(readFileSync(workspaceFile, "utf8")).folders, [{ path: project }], "the folders are still written");

  await plugins.updatePlugin("vscode", { settings: { command: ["/bin/sh", "-c", `printf %s "$0" > '${opened}'`], installExtension: false, workspaceSettings: "editor.tabSize: 2" } });
  await api.runWorkspaceAction({ workspaceId: id, actionId: "vscode:open" });
  assert.deepEqual(JSON.parse(readFileSync(workspaceFile, "utf8")).settings, { "editor.tabSize": 2 }, "valid: applied");
});
