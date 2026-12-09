/* Tests for the push server's part in unread conversations: which conversation each browser shows, and whether its
   tab is visible (the view message). Browsers are fake WebSockets; Claude is the fake from fakeclaude.ts */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import type { ClientMessage, ServerMessage } from "../src/shared/protocol.ts";
import { fakeClaude, init, resultMessage } from "./fakeclaude.ts";
import { eventually, until } from "./helpers.ts";

const home = mkdtempSync(path.join(os.tmpdir(), "hooivork-test-"));
process.env.HOOIVORK_HOME = home; //before config.ts is loaded
after(() => rmSync(home, { recursive: true, force: true }));

const { ConversationRunner } = await import("../src/server/conversations.ts");
const { PushServer } = await import("../src/server/push.ts");
const { createAPI } = await import("../src/server/api.ts");
const { trackUnread } = await import("../src/server/unread.ts");

/** A browser's WebSocket, as far as the push server uses it */
class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  sent: ServerMessage[] = [];
  send(data: string) {
    this.sent.push(JSON.parse(data) as ServerMessage);
  }
  terminate() {
    this.close();
  }
  close() {
    this.readyState = 3;
    this.emit("close");
  }
  /** What the browser sends */
  receive(msg: ClientMessage) {
    this.emit("message", Buffer.from(JSON.stringify(msg)));
  }
}

function setup(script = fakeClaude(async function* () { yield resultMessage(); })) {
  const runner = new ConversationRunner({ query: script.query });
  const services = { conversations: runner, terminals: new EventEmitter as never };
  const push = new PushServer(services);
  const seen: string[] = [];
  push.on("seen", (convId: string) => seen.push(convId));
  const browser = () => {
    const socket = new FakeSocket;
    push.add(socket as never);
    return socket;
  };
  return { runner, services, push, seen, browser };
}

test("A conversation is seen while a browser shows it in a visible tab", () => {
  const { push, seen, browser } = setup();
  const tab = browser();
  assert.equal(push.isSeen("conv1"), false);

  tab.receive({ type: "view", convId: "conv1", visible: false });
  assert.equal(push.isSeen("conv1"), false, "a hidden tab doesn't count");
  assert.deepEqual(seen, []);

  tab.receive({ type: "view", convId: "conv1", visible: true });
  assert.equal(push.isSeen("conv1"), true);
  assert.equal(push.isSeen("conv2"), false);
  assert.deepEqual(seen, ["conv1"]);

  tab.receive({ type: "view", convId: "conv2", visible: true });
  assert.equal(push.isSeen("conv1"), false, "it shows another conversation now");
  assert.deepEqual(seen, ["conv1", "conv2"]);

  tab.receive({ type: "view", convId: "conv2", visible: false });
  assert.equal(push.isSeen("conv2"), false, "the tab was hidden");

  tab.receive({ type: "view", convId: null, visible: true });
  assert.equal(push.isSeen("conv2"), false);
  assert.deepEqual(seen, ["conv1", "conv2"], "watching nothing sees nothing");
});

test("Any browser showing it counts, until it disconnects", () => {
  const { push, browser } = setup();
  const hidden = browser();
  const visible = browser();
  hidden.receive({ type: "view", convId: "conv1", visible: false });
  visible.receive({ type: "view", convId: "conv1", visible: true });
  assert.equal(push.isSeen("conv1"), true);

  visible.close();
  assert.equal(push.isSeen("conv1"), false);
});

test("A view without visible counts as not visible", () => {
  const { push, browser } = setup();
  const tab = browser();
  tab.receive({ type: "view", convId: "conv1" } as never);
  assert.equal(push.isSeen("conv1"), false);
});

test("Unread follows what the browsers show", async () => {
  const claude = fakeClaude(async function* (turn) {
    yield init(`fake-session-${turn.prompt}`, home);
    yield resultMessage();
  });
  const { runner, services, push, browser } = setup(claude);
  trackUnread([runner], push);
  const api = createAPI(services);
  const workspaceId = await api.addWorkspace({ title: "Test", folders: [{ type: "folder", value: home }] });
  const unreadOf = async (convId: string) => (await api.listConversations({ workspaceId })).find(c => c.id === convId)?.unread;
  const settle = () => new Promise(resolve => setTimeout(resolve, 50)); //the unread flag is written after the turn

  //Shown in a visible tab while its turn ends: stays read
  const tab = browser();
  const watched = await api.startConversation({ workspaceId, prompt: "watched" });
  tab.receive({ type: "view", convId: watched, visible: true });
  await until(runner, watched, live => !live.running);
  await settle();
  assert.equal(await unreadOf(watched), false);

  //Shown in a hidden tab: becomes unread, and read when the tab is shown
  const hidden = await api.startConversation({ workspaceId, prompt: "hidden" });
  tab.receive({ type: "view", convId: hidden, visible: false });
  await until(runner, hidden, live => !live.running);
  await eventually(async () => assert.equal(await unreadOf(hidden), true));
  tab.receive({ type: "view", convId: hidden, visible: true });
  await eventually(async () => assert.equal(await unreadOf(hidden), false));
});
