/* Tests for file references in the chat (server/filelinks.ts): resolving the links Claude writes, and the checks
   that keep the file viewer inside the work folders */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-filelinks-"));
process.env.HOOIVORK_HOME = path.join(home, "hooivork"); //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { renderMarkdown } = await import("../src/server/chatmodel.ts");
const { checkFileInFolders, filePermalink, getFileDiff, parseDiff, parseFileHref, readFileView, remoteWebUrl, revealFile } = await import("../src/server/filelinks.ts");

const project = path.join(home, "project");
const other = path.join(home, "other");
const outside = path.join(home, "outside");
for (const dir of [path.join(project, "src"), other, outside])
  mkdirSync(dir, { recursive: true });
writeFileSync(path.join(project, "src", "main.ts"), Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
writeFileSync(path.join(project, "README.md"), "# Readme\n");
writeFileSync(path.join(other, "lib.ts"), "export {};\n");
writeFileSync(path.join(outside, "secret.txt"), "secret\n");
writeFileSync(path.join(project, "image.bin"), Buffer.from([1, 2, 0, 3]));
symlinkSync(path.join(outside, "secret.txt"), path.join(project, "escape.txt"));
const folders = [project, other];

test("hrefs without a scheme are file references, with GitHub-style or :line numbers", () => {
  assert.deepEqual(parseFileHref("src/main.ts#L12"), { path: "src/main.ts", line: 12 });
  assert.deepEqual(parseFileHref("src/main.ts#L12-L20"), { path: "src/main.ts", line: 12, endLine: 20 });
  assert.deepEqual(parseFileHref("src/main.ts:12"), { path: "src/main.ts", line: 12 });
  assert.deepEqual(parseFileHref("src/main.ts:12:5"), { path: "src/main.ts", line: 12 });
  assert.deepEqual(parseFileHref("src/my%20file.ts"), { path: "src/my file.ts" });
  assert.deepEqual(parseFileHref("/abs/file.ts"), { path: "/abs/file.ts" });
  for (const href of ["https://example.com/x.ts", "mailto:a@b.c", "vscode://file/x", "#section", "//host/x", ""])
    assert.equal(parseFileHref(href), null, href);
});

test("links to files in the work folders are marked with the absolute path and line", () => {
  const html = renderMarkdown("See [main.ts:12](src/main.ts#L12) and [lib](lib.ts).", folders);
  const main = path.join(project, "src/main.ts");
  assert.match(html, new RegExp(`<a class="file-link" data-file="${main}" title="${main}:12" data-line="12" href="vscode://file${main}:12">main.ts:12</a>`));
  assert.match(html, new RegExp(`<a class="file-link" data-file="${path.join(other, "lib.ts")}"[^>]*>lib</a>`));
});

test("links to files outside the work folders, or missing ones, lose their href", () => {
  for (const href of ["src/missing.ts", "../outside/secret.txt", path.join(outside, "secret.txt"), "escape.txt", "src"]) {
    const html = renderMarkdown(`[x](${href})`, folders);
    assert.doesNotMatch(html, /href=|data-file/, href);
    assert.match(html, /class="file-link file-link--missing"/, href);
  }
  //Without folders (eg. a plan in a permission request) nothing resolves
  assert.doesNotMatch(renderMarkdown("[x](src/main.ts)"), /href=/);
  //Other links stay as they are
  assert.match(renderMarkdown("[x](https://example.com/) https://webhare.dev", folders), /href="https:\/\/example.com\/".*href="https:\/\/webhare.dev"/s);
});

test("inline code that is the path of a file in the work folders becomes a link", () => {
  const html = renderMarkdown("In `src/main.ts:5` and `README.md`, not `main.ts`, `foo.bar` or `npm test`. [`src/main.ts`](src/main.ts#L2)", folders);
  assert.match(html, new RegExp(`<a class="file-link" data-file="${path.join(project, "src/main.ts")}" [^>]*data-line="5"[^>]*><code>src/main.ts:5</code></a>`));
  assert.match(html, /data-file="[^"]*README.md"[^>]*><code>README.md<\/code><\/a>/);
  assert.match(html, /<code>main.ts<\/code>/);
  assert.doesNotMatch(html, /<a[^>]*><code>(main.ts|foo.bar|npm test)/);
  //Inside a link it isn't linked again
  assert.equal(html.match(/<a /g)?.length, 3);
});

test("the viewer only reads files inside the work folders", async () => {
  const view = await readFileView(folders, path.join(project, "src/main.ts"), 12);
  assert.equal(view.relPath, path.join("src", "main.ts"));
  assert.equal(view.folder, project);
  assert.equal(view.totalLines, 30);
  assert.equal(view.firstLine, 1);
  assert.equal(view.lines[11], "line 12");

  await assert.rejects(readFileView(folders, path.join(outside, "secret.txt")), /Not in the workspace's folders/);
  await assert.rejects(readFileView(folders, path.join(project, "..", "outside", "secret.txt")), /Not in the workspace's folders/);
  await assert.rejects(readFileView(folders, path.join(project, "escape.txt")), /Not in the workspace's folders/);
  await assert.rejects(readFileView(folders, "src/main.ts"), /Invalid file path/);
  await assert.rejects(readFileView(folders, path.join(project, "src")), /Not a file/);
  await assert.rejects(readFileView(folders, path.join(project, "nope.ts")), /File not found/);
  await assert.rejects(readFileView(folders, path.join(project, "image.bin")), /binary/);
  await assert.rejects(readFileView([], path.join(project, "README.md")), /Not in the workspace's folders/);
  await assert.rejects(checkFileInFolders(folders, 42 as never), /Invalid file path/);
});

test("only files inside the work folders are shown in the file manager", async () => {
  //Only the refusals: a file that is allowed would really open the Finder
  await assert.rejects(revealFile(folders, path.join(outside, "secret.txt")), /Not in the workspace's folders/);
  await assert.rejects(revealFile(folders, path.join(project, "escape.txt")), /Not in the workspace's folders/);
  await assert.rejects(revealFile(folders, "src/main.ts"), /Invalid file path/);
  await assert.rejects(revealFile(folders, path.join(project, "nope.ts")), /File not found/);
});

test("diffs: uncommitted changes, else the last commit, of files in a git repository", async () => {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd: project });
  git("init", "-q");
  await assert.rejects(getFileDiff([other], path.join(other, "lib.ts")), /isn't in a git repository/);

  const untracked = await getFileDiff(folders, path.join(project, "README.md"));
  assert.match(untracked.description, /Not in git yet/);
  assert.deepEqual(untracked.lines.slice(1), [{ kind: "add", text: "# Readme", newLine: 1 }]);

  git("add", ".");
  git("commit", "-q", "-m", "First commit");
  writeFileSync(path.join(project, "README.md"), "# Readme\n\nMore\n");
  const uncommitted = await getFileDiff(folders, path.join(project, "README.md"));
  assert.equal(uncommitted.description, "Uncommitted changes");
  assert.deepEqual(uncommitted.lines.filter(line => line.kind === "add").map(line => [line.newLine, line.text]), [[2, ""], [3, "More"]]);

  const committed = await getFileDiff(folders, path.join(project, "src/main.ts"));
  assert.match(committed.description, /^Last changed in [0-9a-f]+ \(.*\): First commit$/);
  assert.equal(committed.lines.filter(line => line.kind === "add").length, 30);

  await assert.rejects(getFileDiff(folders, path.join(outside, "secret.txt")), /Not in the workspace's folders/);
});

test("unified diffs are parsed into numbered lines", () => {
  const { lines } = parseDiff("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -3,3 +3,3 @@ fn\n a\n-b\n+c\n d\n\\ No newline at end of file\n");
  assert.deepEqual(lines, [
    { kind: "hunk", text: "@@ -3,3 +3,3 @@ fn" },
    { kind: "context", text: "a", oldLine: 3, newLine: 3 },
    { kind: "del", text: "b", oldLine: 4 },
    { kind: "add", text: "c", newLine: 4 },
    { kind: "context", text: "d", oldLine: 5, newLine: 5 }
  ]);
});

test("permalinks for GitHub and GitLab remotes", () => {
  assert.equal(remoteWebUrl("git@github.com:WebHare/platform.git"), "https://github.com/WebHare/platform");
  assert.equal(remoteWebUrl("https://user@gitlab.webhare.com/webharebv/hooivork.git\n"), "https://gitlab.webhare.com/webharebv/hooivork");
  assert.equal(remoteWebUrl("ssh://git@gitlab.example.com:2222/group/sub/repo.git"), "https://gitlab.example.com/group/sub/repo");
  assert.equal(remoteWebUrl("/some/local/path"), null);
  assert.equal(remoteWebUrl("file:///some/local/path"), null);

  assert.deepEqual(filePermalink("https://github.com/WebHare/platform", "abc123", "whtree/jssdk/a b.ts", 269, 272),
    { url: "https://github.com/WebHare/platform/blob/abc123/whtree/jssdk/a%20b.ts#L269-L272", kind: "GitHub" });
  assert.deepEqual(filePermalink("https://gitlab.webhare.com/webharebv/hooivork", "abc123", "src/x.ts", 5),
    { url: "https://gitlab.webhare.com/webharebv/hooivork/-/blob/abc123/src/x.ts#L5", kind: "GitLab" });
});
