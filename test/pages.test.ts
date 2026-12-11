/* Tests for show_page: checking the address, and the page item the chat shows for a call */

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPageUrl, clampPageHeight, getPageInfo } from "../src/shared/pages.ts";
import { messagesToChatItems, renderPageCard } from "../src/server/chatmodel.ts";
import { setOwnHostsSource } from "../src/server/config.ts";
import { allowedTools, showPageToolName } from "../src/server/tools.ts";

const own = ["127.0.0.1:7775", "localhost:7775", "arnold.local:7800"];

test("show_page takes https: addresses, and http: only for this machine", () => {
  assert.equal(checkPageUrl("https://example.com/#launch/abc").href, "https://example.com/#launch/abc");
  assert.equal(checkPageUrl("http://localhost:3000/x").host, "localhost:3000");
  assert.equal(checkPageUrl("http://127.0.0.1:8080/").host, "127.0.0.1:8080");
  assert.equal(checkPageUrl("http://[::1]:8080/").hostname, "[::1]");
  assert.equal(checkPageUrl("http://app.localhost/").hostname, "app.localhost");
  for (const url of ["http://example.com/", "javascript:alert(1)", "data:text/html,<b>x</b>", "file:///etc/passwd", "about:blank", "blob:https://example.com/x", "ftp://example.com/"])
    assert.throws(() => checkPageUrl(url), /Only https:/, url);
  assert.throws(() => checkPageUrl("not an address"), /Not a valid address/);
  assert.throws(() => checkPageUrl("https://user:secret@example.com/"), /user name or password/);
});

test("show_page never shows Hooivork itself", () => {
  assert.throws(() => checkPageUrl("http://127.0.0.1:7775/", own), /its own pages/);
  assert.throws(() => checkPageUrl("http://LOCALHOST:7775/#!/workspace/x", own), /its own pages/);
  assert.throws(() => checkPageUrl("https://arnold.local:7800/", own), /its own pages/);
  //Other ports of the same machine are other programs
  assert.equal(checkPageUrl("http://127.0.0.1:7776/", own).port, "7776");
});

test("the height Claude asks for is kept within limits", () => {
  assert.equal(clampPageHeight(undefined), 500);
  assert.equal(clampPageHeight("600"), 500);
  assert.equal(clampPageHeight(50), 200);
  assert.equal(clampPageHeight(5000), 1500);
  assert.equal(clampPageHeight(640.4), 640);
});

test("getPageInfo makes what the chat shows from a call's input", () => {
  assert.deepEqual(getPageInfo({ url: "https://example.com/app", title: " Edit page ", height: 700, reloadable: false }),
    { url: "https://example.com/app", origin: "https://example.com", title: "Edit page", height: 700, reloadable: false });
  assert.deepEqual(getPageInfo({ url: "https://example.com:8443/" }),
    { url: "https://example.com:8443/", origin: "https://example.com:8443", title: "example.com:8443", height: 500, reloadable: true });
  assert.equal(getPageInfo({ url: "http://example.com/" }), null);
  assert.equal(getPageInfo({ title: "no url" }), null);
  assert.equal(getPageInfo(null), null);
  assert.equal(getPageInfo({ url: "http://127.0.0.1:7775/" }, own), null);
});

test("show_page is allowed without asking", () => {
  assert.ok(allowedTools.has(showPageToolName));
});

/** A show_page call and (unless `result` is null) its result, as messages of a transcript */
function pageCall(input: unknown, result: { text: string; failed?: boolean } | null = { text: "Shown" }) {
  return [
    { type: "assistant", uuid: "a1", message: { content: [{ type: "tool_use", id: "toolu_1", name: showPageToolName, input }] } },
    ...result ? [{ type: "user", uuid: "u1", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: result.text, is_error: result.failed }] } }] : []
  ];
}

test("a show_page call shows a page item after its line, also before it has its result", () => {
  for (const messages of [pageCall({ url: "https://example.com/x", title: "X" }), pageCall({ url: "https://example.com/x", title: "X" }, null)]) {
    const items = messagesToChatItems(messages);
    assert.deepEqual(items.map(item => item.role), ["tool", "page"]);
    const page = items[1];
    assert.equal(page.key, "a1-page0");
    assert.equal(page.toolUseId, "toolu_1");
    assert.deepEqual(page.page, { url: "https://example.com/x", origin: "https://example.com", title: "X", height: 500, reloadable: true });
    assert.equal(page.html, renderPageCard(page.page!));
  }
});

test("a show_page call that failed, or whose address can't be shown, has no page", () => {
  assert.deepEqual(messagesToChatItems(pageCall({ url: "https://example.com/" }, { text: "No", failed: true })).map(item => item.role), ["tool"]);
  assert.deepEqual(messagesToChatItems(pageCall({ url: "javascript:alert(1)" })).map(item => item.role), ["tool"]);
  //Hooivork's own address, also when the transcript has it
  setOwnHostsSource(() => own);
  try {
    assert.deepEqual(messagesToChatItems(pageCall({ url: "http://127.0.0.1:7775/" })).map(item => item.role), ["tool"]);
  } finally {
    setOwnHostsSource(() => []);
  }
});

test("the page card escapes what it shows", () => {
  assert.equal(renderPageCard({ url: "https://example.com/?a=1&b=\"2\"", origin: "https://example.com", title: "<b>x</b>", height: 500, reloadable: true }),
    `<div class="chat-page-card"><a href="https://example.com/?a=1&#38;b=&#34;2&#34;" target="_blank" rel="noopener noreferrer">&#60;b&#62;x&#60;/b&#62;</a> <span class="chat-page-card__origin">https://example.com</span></div>`);
});
