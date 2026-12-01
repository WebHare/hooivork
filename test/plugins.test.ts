/* Tests for workspace actions of plugins (server/plugins.ts) and the VS Code plugin. They run against a temporary data
   folder */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const plugins = await import("../src/server/plugins.ts");
const { createAPI } = await import("../src/server/api.ts");
const { slugify, writeWorkspaceFile } = await import("../src/plugins/vscode/index.ts");

const api = createAPI({ conversations: {} as never, terminals: {} as never });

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
  await plugins.loadPlugins({
    port: 0, host: "", plugins: {
      //Stands in for VS Code: writes down which file it was asked to open ($0, the argument added after the command)
      vscode: { command: ["/bin/sh", "-c", `printf %s "$0" > '${opened}'`] },
      //A WebHare module folder that can't be resolved: there is no wh
      webhare: { command: ["/nonexistent/wh"] }
    }
  });
  assert.deepEqual(plugins.getWorkspaceActions(), [{ id: "vscode:open", title: "Open in VS Code" }]);
  const id = await api.addTask({ title: "Two folders", folders: [{ type: "folder", value: project }, { type: "webhare:module", value: "gone" }, { type: "folder", value: docs }] });

  await api.runWorkspaceAction({ taskId: id, actionId: "vscode:open" });
  const file = readFileSync(opened, "utf8");
  assert.equal(file, path.join(home, "workspaces", id, "vscode", "two-folders.code-workspace"));
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).folders, [{ path: project }, { path: docs }], "a folder that can't be resolved is left out");
  await assert.rejects(api.runWorkspaceAction({ taskId: id, actionId: "vscode:nope" }), /Unknown workspace action/);
});

test("an error starting VS Code is reported", async () => {
  const { createPlugin } = await import("../src/plugins/vscode/index.ts");
  const dataDir = path.join(home, "vscode-error");
  mkdirSync(dataDir);
  const [action] = createPlugin({ command: ["/nonexistent/code"] }).workspaceActions!;
  await assert.rejects(action.run({ taskId: "x", title: "x", folders: [home], dataDir }), /Cannot start VS Code/);
  await assert.rejects(action.run({ taskId: "x", title: "x", folders: [], dataDir }), /no folders/);
  assert.ok(existsSync(path.join(dataDir, "x.code-workspace")));
});
