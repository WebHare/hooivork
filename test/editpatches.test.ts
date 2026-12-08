/* Tests for reading the patches of edit tool calls from a transcript file (server/editpatches.ts) */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const configDir = mkdtempSync(path.join(os.tmpdir(), "hooivork-editpatches-"));
after(() => rmSync(configDir, { recursive: true, force: true }));
process.env.CLAUDE_CONFIG_DIR = configDir;

const { findTranscriptFile, readEditPatches } = await import("../src/server/editpatches.ts");

const hunk = { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] };

test("the patches are found by the uuid of their entry, also in a project folder with another name", async () => {
  const sessionId = crypto.randomUUID();
  const folder = path.join(configDir, "projects", "shortened-name-123");
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${sessionId}.jsonl`);
  writeFileSync(file, [
    { uuid: "u1", type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1" }] }, toolUseResult: { structuredPatch: [hunk], originalFile: "a" } },
    { uuid: "u2", type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_2" }, { type: "tool_result", tool_use_id: "toolu_3" }] }, toolUseResult: { structuredPatch: [hunk] } },
    { uuid: "u3", type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_4" }] }, toolUseResult: { structuredPatch: [{ lines: "nope" }] } },
    { uuid: "u4", type: "assistant", message: { content: [{ type: "text", text: "mentions \"structuredPatch\" only" }] } }
  ].map(entry => JSON.stringify(entry)).join("\n") + "\n{\"structuredPatch\": [half a line");

  assert.equal(await findTranscriptFile(sessionId, "/some/long/working/folder"), file);
  const patches = await readEditPatches(sessionId, "/some/long/working/folder");
  //only u1: u2 has two results (which one is its patch for?), u3's patch isn't a patch, u4 has none
  assert.deepEqual([...patches], [["u1", { toolu_1: [hunk] }]]);
});

test("without a transcript, or with a session id that isn't one, there are no patches", async () => {
  assert.equal(await findTranscriptFile(crypto.randomUUID(), "/x"), null);
  assert.equal(await findTranscriptFile("../../etc/passwd", "/x"), null);
  assert.equal((await readEditPatches(crypto.randomUUID(), "/x")).size, 0);
});
