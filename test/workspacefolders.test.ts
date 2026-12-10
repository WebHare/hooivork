/* Tests for the folders of workspaces, through the API. They run against a temporary data folder */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { createAPI } = await import("../src/server/api.ts");
const { getResumeCommand } = await import("../src/server/claude.ts");

const api = createAPI({ conversations: {} as never, terminals: {} as never });

const primary = path.join(home, "project");
const docs = path.join(home, "docs");
const lib = path.join(home, "lib");
for (const dir of [primary, docs, lib])
  mkdirSync(dir);

const folder = (value: string) => ({ type: "folder", value });

test("a workspace needs a title and at least one valid folder, each only once", async () => {
  await assert.rejects(api.addWorkspace({ title: "No folders", folders: [] }), /at least one folder/);
  await assert.rejects(api.addWorkspace({ title: " ", folders: [folder(primary)] }), /needs a title/);
  await assert.rejects(api.addWorkspace({ title: "Empty", folders: [folder(" ")] }), /Folder is required/);
  await assert.rejects(api.addWorkspace({ title: "Twice", folders: [folder(docs), folder(docs)] }), /already has/);
  assert.deepEqual(await api.listWorkspaces(), []);
});

test("workspaces work in their folders", async () => {
  const workspaceId = await api.addWorkspace({ title: " Fix it ", folders: [folder(primary + "/")] });
  let details = await api.getWorkspace({ workspaceId });
  assert.equal(details.title, "Fix it");
  assert.equal(details.workFolderPath, primary);
  assert.deepEqual(details.folders.map(f => [f.value, f.path, f.error]), [[primary + "/", primary, ""]]);

  const missing = path.join(home, "missing-plugin-folder");
  await api.updateWorkspace({ workspaceId, title: "Fix it", folders: [folder(lib), folder(docs), folder(missing), folder(lib + "/")] });
  details = await api.getWorkspace({ workspaceId });
  assert.equal(details.workFolderPath, lib, "the first folder is the primary one");
  assert.deepEqual(details.additionalFolders, [docs, missing], "without duplicates of the primary folder");
  const row = (await api.listWorkspaces()).find(t => t.id === workspaceId);
  assert.deepEqual([row?.folder, row?.otherFolders], [lib, 3]);

  await assert.rejects(api.updateWorkspace({ workspaceId, title: "Fix it", folders: [] }), /at least one folder/);
  await assert.rejects(api.updateWorkspace({ workspaceId: "nope", title: "Fix it", folders: [folder(lib)] }), /No such workspace/);
});

test("folders that aren't stored yet can be resolved", async () => {
  const [resolved] = await api.resolveFolders({ folders: [folder(docs + "/")] });
  assert.deepEqual(resolved, { type: "folder", value: docs + "/", description: docs + "/", path: docs, error: "" });
  await assert.rejects(api.resolveFolders({ folders: [folder("")] }), /Folder is required/);
});

test("the command to continue a conversation in a terminal gets the other folders", () => {
  assert.equal(getResumeCommand({ sessionId: "s1", cwd: "/a" }), "cd '/a' && claude --resume s1");
  assert.equal(getResumeCommand({ sessionId: "s1", cwd: "/a" }, ["/b", "/it's"]),
    `cd '/a' && CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1 claude --resume s1 --add-dir '/b' --add-dir '/it'\\''s'`);
});
