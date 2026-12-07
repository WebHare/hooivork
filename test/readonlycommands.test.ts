/* Tests for the shell commands a blocker check may run (readonlycommands.ts) and the hook that enforces them */

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReadOnlyCommand, splitCommand } from "../src/server/readonlycommands.ts";
import { checkHook } from "../src/server/blockers.ts";

const allowed = [
  "git log --oneline -5 origin/main",
  "git -C /tmp/repo status",
  "git --no-pager show HEAD:README.md",
  "git branch -a --contains abc123",
  "git branch --show-current",
  "git tag --list 'v1.*'",
  "git remote -v",
  "git ls-remote origin refs/heads/main",
  "gh pr view 377 -R WebHare/platform --json state,mergedAt",
  "gh pr checks 12",
  "gh api repos/WebHare/platform/pulls/377 --jq '.state | ascii_upcase'",
  "gh api -X GET repos/a/b/issues",
  "glab mr view 42 --repo group/project",
  "glab ci list",
  "curl -sSL https://example.com/status.json | jq .state",
  "curl -H \"Authorization: Bearer x\" -I https://example.com",
  "git log --format=%s | grep -c fix | head -1"
];
const refused = [
  "git commit -m x",
  "git add .",
  "git push",
  "git fetch",
  "git -c core.pager=sh log",
  "git branch newbranch",
  "git branch -D old",
  "git tag v2",
  "git remote add x y",
  "git diff --output=/tmp/x",
  "git stash",
  "gh pr merge 377",
  "gh pr comment 377 -b hi",
  "gh api -X POST repos/a/b/issues",
  "gh api repos/a/b/issues -f title=x",
  "gh api graphql -f query=x",
  "gh pr view 1 --web",
  "glab mr merge 42",
  "curl -d x=1 https://example.com",
  "curl -sSo /tmp/x https://example.com",
  "curl -XPOST https://example.com",
  "curl --output=/tmp/x https://example.com",
  "git log; rm -rf /",
  "git log && git push",
  "git log > /tmp/x",
  "git log $(rm x)",
  "git log `rm x`",
  "echo \"$HOME\"",
  "git log | sh",
  "git log | tail -f",
  "git log | sort -o /tmp/x",
  "rm -rf /tmp/x",
  "FOO=1 git log",
  "git log\nrm x",
  "git log &"
];

test("Commands that only read are allowed", () => {
  for (const command of allowed)
    assert.equal(checkReadOnlyCommand(command), null, command);
});

test("Commands that may change something are refused", () => {
  for (const command of refused)
    assert.equal(typeof checkReadOnlyCommand(command), "string", command);
});

test("Quotes keep shell operators as text", () => {
  assert.deepEqual(splitCommand(`gh api x --jq '.[] | .name; $x' | head "-n" 3`), [["gh", "api", "x", "--jq", ".[] | .name; $x"], ["head", "-n", "3"]]);
});

test("The hook allows a check's Bash command that only reads and denies others", async () => {
  const hook = checkHook([], async () => new Set());
  const run = (command: string) => hook({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } } as never, "t1", { signal: new AbortController().signal });
  const ok = await run("git log -1") as { hookSpecificOutput: { permissionDecision: string } };
  assert.equal(ok.hookSpecificOutput.permissionDecision, "allow");
  const no = await run("git commit -m x") as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  assert.equal(no.hookSpecificOutput.permissionDecision, "deny");
  assert.match(no.hookSpecificOutput.permissionDecisionReason, /only reads|only run/);
});

test("The hook allows the tools that read, read-only MCP tools and opted-in MCP tools, and denies all others", async () => {
  let asked = 0;
  const hook = checkHook(["mcp__GitLab__save_note"], async () => {
    ++asked;
    return new Set(["mcp__GitLab__get_work_item"]);
  });
  const decide = async (tool_name: string) => (await hook({ hook_event_name: "PreToolUse", tool_name, tool_input: {} } as never, "t1", { signal: new AbortController().signal }) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision;
  for (const tool of ["Read", "Grep", "Glob", "WebFetch", "WebSearch", "ToolSearch", "mcp__GitLab__get_work_item", "mcp__GitLab__save_note"])
    assert.equal(await decide(tool), "allow", tool);
  for (const tool of ["Write", "Edit", "Agent", "mcp__GitLab__accept_merge_request", "mcp__vscode-mcp__write_file"])
    assert.equal(await decide(tool), "deny", tool);
  assert.equal(asked, 1, "the read-only tools are asked once");
});

test("Without the read-only tools, MCP tools that aren't opted in are denied", async () => {
  const hook = checkHook([], async () => { throw new Error("no status"); });
  const out = await hook({ hook_event_name: "PreToolUse", tool_name: "mcp__GitLab__get_work_item", tool_input: {} } as never, "t1", { signal: new AbortController().signal }) as { hookSpecificOutput: { permissionDecision: string } };
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
});
