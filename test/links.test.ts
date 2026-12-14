/* Tests for the links to workspaces and conversations: the hash format, recognising links in the chat, where a link
   leads (resolveConversationLink) and the tools that give Claude the links (list_conversations). They run against a
   temporary data folder */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { conversationHash, conversationIdOfDraft, conversationUrl, draftIdOfConversation, parseConversationHash, parseConversationUrl } = await import("../src/shared/links.ts");
const { createAPI } = await import("../src/server/api.ts");
const { setBaseUrl } = await import("../src/server/config.ts");
const { getWorkspace, newConversationId, updateState } = await import("../src/server/state.ts");
const { allowedTools, instructionsFor, workspaceTools } = await import("../src/server/tools.ts");
const { renderMarkdown } = await import("../src/server/chatmodel.ts");
const { browserUrl } = await import("../vscode-extension/src/backend.ts");

const api = createAPI({
  conversations: { isActive: () => false, getLive: () => ({ running: false, background: [], requests: [] }), hasRun: () => false } as never
});

const workspaceA = "0b7a3c52-4e1f-4c3b-9a65-2f8d1e0c9b11";
const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map(block => block.text ?? "").join("");

/** Add a conversation to a workspace directly, without running it */
async function addConversation(workspaceId: string, fields: { name: string; prompt?: string; sessionId?: string; archived?: string; lastMessage?: string; question?: string; unread?: boolean; dismissed?: boolean }) {
  const id = newConversationId();
  await updateState(state => {
    getWorkspace(state, workspaceId).conversations.push({ id, sessionId: "", prompt: "", started: "2026-11-01T10:00:00.000Z", startFolder: home, cwd: home, ...fields });
  });
  return id;
}

test("the hash of a workspace or conversation", () => {
  assert.equal(conversationHash({ workspaceId: workspaceA, convId: "a1b2c3d4e5f6" }), `#!/workspace/${workspaceA}/conversation/a1b2c3d4e5f6`);
  assert.equal(conversationHash({ workspaceId: workspaceA, convId: "" }), `#!/workspace/${workspaceA}`);
  assert.deepEqual(parseConversationHash(`#!/workspace/${workspaceA}/conversation/a1b2c3d4e5f6`), { workspaceId: workspaceA, convId: "a1b2c3d4e5f6" });
  assert.deepEqual(parseConversationHash(`#!/workspace/${workspaceA}`), { workspaceId: workspaceA, convId: "" });
  //A spot in the chat: a tool call's id or a chat item's key, its case kept
  assert.deepEqual(parseConversationHash(`#!/workspace/${workspaceA}/conversation/a1b2c3d4e5f6/item/toolu_01AbC`), { workspaceId: workspaceA, convId: "a1b2c3d4e5f6", anchor: "toolu_01AbC" });
  assert.equal(conversationHash({ workspaceId: workspaceA, convId: "a1b2c3d4e5f6", anchor: "4f1e-2" }), `#!/workspace/${workspaceA}/conversation/a1b2c3d4e5f6/item/4f1e-2`);
  assert.equal(conversationHash({ workspaceId: workspaceA, convId: "", anchor: "x" }), `#!/workspace/${workspaceA}`, "no spot without a conversation");
  assert.equal(parseConversationHash(`#!/workspace/${workspaceA}/item/x`), null);
  assert.equal(parseConversationHash(`#!/workspace/${workspaceA}/conversation/a1b2c3d4e5f6/item/a b`), null);
  assert.deepEqual(parseConversationHash(`#!/workspace/${workspaceA.toUpperCase()}/`), { workspaceId: workspaceA, convId: "" });
  //Percent-encoded, as VS Code may open it
  assert.deepEqual(parseConversationHash(`#%21%2Fworkspace%2F${workspaceA}%2Fconversation%2Fa1b2c3d4e5f6`), { workspaceId: workspaceA, convId: "a1b2c3d4e5f6" });
  for (const bad of ["", "#", "#!/workspace/", "#!/workspace/nope", `#/workspace/${workspaceA}`, `#!/workspace/${workspaceA}/conversation/`, `#!/workspace/${workspaceA}/conversation/../x`, `#!/workspace/${workspaceA}x`, "#%E0%A4%A"])
    assert.equal(parseConversationHash(bad), null, bad);

  assert.equal(conversationUrl("http://127.0.0.1:7775/", { workspaceId: workspaceA, convId: "abc" }), `http://127.0.0.1:7775/#!/workspace/${workspaceA}/conversation/abc`);
  assert.equal(conversationUrl("http://[::1]:7799", { workspaceId: workspaceA, convId: "" }), `http://[::1]:7799/#!/workspace/${workspaceA}`);

  //A draft for a new conversation has the id of the conversation it becomes
  assert.equal(conversationIdOfDraft("new-0123456789ab"), "0123456789ab");
  assert.equal(draftIdOfConversation("0123456789ab"), "new-0123456789ab");
  for (const notDraft of ["0123456789ab", "new-0123", "new-0123456789abc", ""])
    assert.equal(conversationIdOfDraft(notDraft), "", notDraft);
});

test("a link in the chat is a link to a conversation only if it points at this Hooivork", () => {
  const origin = "http://127.0.0.1:7775";
  const hash = `#!/workspace/${workspaceA}/conversation/abc`;
  const link = { workspaceId: workspaceA, convId: "abc" };
  assert.deepEqual(parseConversationUrl(`http://127.0.0.1:7775/${hash}`, origin), link);
  assert.deepEqual(parseConversationUrl(`http://localhost:7775/${hash}`, origin), link, "another loopback address of the same backend");
  assert.deepEqual(parseConversationUrl(`http://[::1]:7775/${hash}`, origin), link);
  assert.deepEqual(parseConversationUrl(hash, origin), link, "just the hash");
  assert.deepEqual(parseConversationUrl(`http://192.168.1.5:7775/${hash}`, "http://192.168.1.5:7775"), link);
  for (const other of [`http://127.0.0.1:7799/${hash}`, `https://127.0.0.1:7775/${hash}`, `http://127.0.0.1:7775/other${hash}`,
    `http://127.0.0.1:7775/?token=x${hash}`, `http://example.com:7775/${hash}`, "http://127.0.0.1:7775/", "http://127.0.0.1:7775/#top", "not a url", "vscode://file/x.ts"])
    assert.equal(parseConversationUrl(other, origin), null, other);
});

test("a link to a conversation in Claude's text stays a plain link", () => {
  const url = `http://127.0.0.1:7775/#!/workspace/${workspaceA}/conversation/abc`;
  assert.match(renderMarkdown(`See [the login page](${url}).`, [home]), new RegExp(`<a href="${url.replace(/[.?*+^$[\]\\(){}|-]/g, "\\$&")}"[^>]*>the login page</a>`));
  assert.match(renderMarkdown(`See ${url}`, [home]), /<a href="http:\/\/127\.0\.0\.1:7775\/#!\/workspace\//);
  assert.match(renderMarkdown(`[here](#!/workspace/${workspaceA})`, [home]), new RegExp(`<a href="#!/workspace/${workspaceA}">here</a>`));
});

test("a link leads to its conversation, also when it moved or is archived, and falls back when it's gone", async () => {
  const first = await api.addWorkspace({ title: "First", folders: [{ type: "folder", value: home }] });
  const second = await api.addWorkspace({ title: "Second", folders: [{ type: "folder", value: home }] });
  const here = await addConversation(first, { name: "Here" });
  const moved = await addConversation(second, { name: "Moved" });
  const archived = await addConversation(first, { name: "Old", archived: "2026-11-02T10:00:00.000Z" });

  assert.deepEqual(await api.resolveConversationLink({ workspaceId: first, convId: here }), { workspaceId: first, convId: here, archived: false, problem: "" });
  assert.deepEqual(await api.resolveConversationLink({ workspaceId: first, convId: "" }), { workspaceId: first, convId: "", archived: false, problem: "" });
  assert.deepEqual(await api.resolveConversationLink({ workspaceId: first }), { workspaceId: first, convId: "", archived: false, problem: "" });
  assert.deepEqual(await api.resolveConversationLink({ workspaceId: first, convId: moved }), { workspaceId: second, convId: moved, archived: false, problem: "" });
  assert.deepEqual(await api.resolveConversationLink({ workspaceId: workspaceA, convId: moved }), { workspaceId: second, convId: moved, archived: false, problem: "" }, "found without its workspace");
  assert.deepEqual(await api.resolveConversationLink({ workspaceId: first, convId: archived }), { workspaceId: first, convId: archived, archived: true, problem: "" });

  const gone = await api.resolveConversationLink({ workspaceId: first, convId: "ffffffffffff" });
  assert.deepEqual({ ...gone, problem: "" }, { workspaceId: first, convId: "", archived: false, problem: "" });
  assert.match(gone.problem, /ffffffffffff.*no longer exists in workspace 'First'/);
  const noWorkspace = await api.resolveConversationLink({ workspaceId: workspaceA, convId: "ffffffffffff" });
  assert.deepEqual({ ...noWorkspace, problem: "" }, { workspaceId: "", convId: "", archived: false, problem: "" });
  assert.match(noWorkspace.problem, /workspace of this link .* no longer exists/);
  assert.match((await api.resolveConversationLink({ workspaceId: "../etc", convId: "" })).problem, /no longer exists/);
});

test("Claude can find conversations, with their links", async () => {
  setBaseUrl("127.0.0.1", 7781);
  const own = await api.addWorkspace({ title: "Own", folders: [{ type: "folder", value: home }] });
  const other = await api.addWorkspace({ title: "Other", folders: [{ type: "folder", value: home }] });
  const current = await addConversation(own, { name: "Current", prompt: "What are we doing", lastMessage: "2026-11-05T10:00:00.000Z" });
  const login = await addConversation(other, { name: "Login page", prompt: "Fix the login page:\n  the button\tis misaligned", sessionId: "11111111-2222-3333-4444-555555555555", lastMessage: "2026-11-04T10:00:00.000Z" });
  const oldLogin = await addConversation(other, { name: "Old login work", prompt: "Login redesign " + "x".repeat(400), sessionId: "66666666-2222-3333-4444-555555555555", archived: "2026-11-03T10:00:00.000Z" });
  const { listConversations, listWorkspaces } = workspaceTools(own, current);
  const list = async (params: { workspace_id?: string; query?: string; include_archived?: boolean; limit?: number }) => text(await listConversations.handler({ workspace_id: undefined, query: undefined, status: undefined, include_archived: undefined, limit: undefined, ...params }, undefined));

  //All workspaces, newest first; archived ones left out
  const all = await list({});
  assert.ok(all.indexOf("- Current (this conversation)") < all.indexOf("- Login page"));
  assert.doesNotMatch(all, /Old login work/);
  assert.ok(all.includes([
    "- Login page",
    `  link: http://127.0.0.1:7781/#!/workspace/${other}/conversation/${login}`,
    `  id: ${login}`,
    `  workspace: Other (id ${other})`,
    "  status: Done (done)",
    "  first prompt: Fix the login page: the button is misaligned",
    "  started: 2026-11-01T10:00:00.000Z",
    "  last message: 2026-11-04T10:00:00.000Z",
    `  folder: ${home}`,
    "  session id: 11111111-2222-3333-4444-555555555555"
  ].join("\n")), all);
  assert.match(all, new RegExp(`workspace: Own \\(id ${own}, this conversation's workspace\\)`));

  //The query: every word, in the name or prompt, any case
  const found = await list({ query: "LOGIN button" });
  assert.match(found, /- Login page/);
  assert.doesNotMatch(found, /Current/);
  assert.match(await list({ query: "login nothing" }), /No conversations found \(archived ones left out: use include_archived\)/);
  const withArchived = await list({ query: "login", include_archived: true });
  assert.match(withArchived, /- Old login work\n/);
  assert.match(withArchived, /archived: 2026-11-03T10:00:00.000Z/);
  assert.match(withArchived, /first prompt: Login redesign x+…\n/);
  assert.ok(withArchived.split("\n").find(line => line.startsWith("  first prompt: Login redesign"))!.length <= "  first prompt: ".length + 300);

  //A session id (eg. found by grepping the transcripts) or conversation id finds it, archived or not
  assert.match(await list({ query: "66666666-2222-3333-4444-555555555555" }), new RegExp(`- Old login work\\n  link: http://127.0.0.1:7781/#!/workspace/${other}/conversation/${oldLogin}`));
  assert.match(await list({ query: login }), /- Login page/);

  //One workspace; an unknown one fails
  assert.doesNotMatch(await list({ workspace_id: own }), /Login page/);
  const unknown = await listConversations.handler({ workspace_id: workspaceA, query: undefined, status: undefined, include_archived: undefined, limit: undefined }, undefined);
  assert.equal(unknown.isError, true);
  assert.match(text(unknown), /no workspace with id/);

  //The limit
  const limited = await list({ limit: 1 });
  assert.match(limited, /- Current/);
  assert.doesNotMatch(limited, /Login page/);
  assert.match(limited, /\d+ more: use a query or a higher limit/);

  //The workspaces come with their links, and the instructions with the conversation's own
  assert.match(text(await listWorkspaces.handler({ include_archived: false }, undefined)), new RegExp(`- Other\\n  id: ${other}\\n  link: http://127.0.0.1:7781/#!/workspace/${other}\\n`));
  const instructions = instructionsFor(own, current);
  assert.match(instructions, /list_conversations/);
  assert.match(instructions, /Markdown link/);
  assert.ok(instructions.includes(`This conversation's own link is http://127.0.0.1:7781/#!/workspace/${own}/conversation/${current}, and its workspace's http://127.0.0.1:7781/#!/workspace/${own}.`));
  assert.ok(allowedTools.has("mcp__hooivork__list_conversations"));
});

test("Claude sees the status of each conversation, and can list only those with some statuses", async () => {
  setBaseUrl("127.0.0.1", 7781);
  const ws = await api.addWorkspace({ title: "Statuses", folders: [{ type: "folder", value: home }] });
  const session = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-0000-0000-0000-000000000000`;
  const asking = await addConversation(ws, { name: "Asking", sessionId: session(1), question: "Which config file?" });
  const unread = await addConversation(ws, { name: "Unread one", sessionId: session(2), unread: true });
  const dismissed = await addConversation(ws, { name: "Dismissed one", sessionId: session(3), dismissed: true });
  await addConversation(ws, { name: "Never started" });
  await addConversation(ws, { name: "Put away", sessionId: session(4), archived: "2026-11-03T10:00:00.000Z" });
  const { listConversations } = workspaceTools(ws, asking);
  const list = async (status?: Array<"waiting" | "unread" | "question" | "done" | "dismissed" | "new" | "archived">) => text(await listConversations.handler({ workspace_id: ws, query: undefined, status, include_archived: undefined, limit: undefined }, undefined));

  const all = await list();
  assert.match(all, new RegExp(`id: ${asking}\n  workspace: .*\n  status: Has a question \\(question\\): Which config file\\?, waits for the user\n`));
  assert.match(all, new RegExp(`id: ${unread}\n  workspace: .*\n  status: Done \\(done\\), unread, waits for the user\n`));
  assert.match(all, new RegExp(`id: ${dismissed}\n  workspace: .*\n  status: Dismissed \\(dismissed\\)\n`));
  assert.match(all, /- Never started\n(.*\n){3}  status: Not started \(new\)\n/);

  const names = (listed: string) => [...listed.matchAll(/^- (.*?)(?: \(this conversation\))?$/gm)].map(match => match[1]).sort();
  assert.deepEqual(names(await list(["waiting"])), ["Asking", "Unread one"]);
  assert.deepEqual(names(await list(["unread"])), ["Unread one"]);
  assert.deepEqual(names(await list(["done", "new"])), ["Never started", "Unread one"]);
  assert.deepEqual(names(await list(["dismissed"])), ["Dismissed one"]);
  //Archived ones come along when asked for by their status
  assert.deepEqual(names(await list(["archived"])), ["Put away"]);
  assert.match(await list(["archived"]), /status: Archived \(archived\)\n/);
  assert.deepEqual(names(await list(["question"])), ["Asking"]);
  //Along with a query: both must match
  assert.match(text(await listConversations.handler({ workspace_id: ws, query: "unread", status: ["question"], include_archived: undefined, limit: undefined }, undefined)), /No conversations found/);
});

test("the VS Code extension opens a conversation in the browser from its ids only", () => {
  const backend = { origin: "http://127.0.0.1:7775", cookie: "hooivork_token_7775=abc+/=def" };
  assert.equal(browserUrl(backend, { workspaceId: workspaceA, convId: "a1b2c3d4e5f6" }), `http://127.0.0.1:7775/?token=abc%2B%2F%3Ddef#!/workspace/${workspaceA}/conversation/a1b2c3d4e5f6`);
  assert.equal(browserUrl(backend, { workspaceId: workspaceA, convId: "" }), `http://127.0.0.1:7775/?token=abc%2B%2F%3Ddef#!/workspace/${workspaceA}`);
  for (const link of [{ workspaceId: "nope", convId: "" }, { workspaceId: workspaceA, convId: "../x" }, { workspaceId: workspaceA, convId: "abc#x" }, { workspaceId: workspaceA.toUpperCase(), convId: "" }])
    assert.equal(browserUrl(backend, link), null, JSON.stringify(link));
});
