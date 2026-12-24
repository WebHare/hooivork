/* The WebSocket side of the backend: pushes what changes by itself to the browser (streaming chat text, "the
   lists changed"). The messages are described in shared/protocol.ts */

import { EventEmitter } from "node:events";
import type { WebSocket } from "ws";
import type { ClientMessage, NotifyMessage, SavedDraft, ServerMessage } from "../shared/protocol.ts";
import type { Attention } from "./attention.ts";
import { renderMarkdown, renderThinking } from "./chatmodel.ts";
import { getConversationFolders } from "./filelinks.ts";
import type { Services } from "./api.ts";
import { pluginEvents } from "./plugins.ts";
import { settingsEvents, type Settings } from "./settings.ts";
import { readState, stateEvents } from "./state.ts";
import { draftEvents } from "./drafts.ts";
import { describeQueuedText, inboxEvents } from "./inbox.ts";
import type { Viewers } from "./unread.ts";
import type { UsageReport } from "../shared/usage.ts";
import type { UpdateStatus } from "../shared/updates.ts";
import type { RestartRequest } from "../shared/restart.ts";
import { restartEvents } from "./restart.ts";
import { browsers } from "./browser.ts";
import { isBrowserInput, type BrowserState } from "../shared/browser.ts";

/** Streaming text arrives per token: don't render and send it more often than this */
const liveInterval = 100;
/** "changed" often comes in bursts */
const changedInterval = 50;
/** Skip screencast frames while this much is still waiting to be sent to the browser (a slow connection) */
const maxBufferedFrames = 2 * 1024 * 1024;

class Client {
  private socket: WebSocket;
  private services: Services;
  private watching: string | null = null;
  /** The work folders of the watched conversation, to resolve links to files in the streaming text */
  private watchFolders: readonly string[] = [];
  /** The conversation the user has selected and whether the browser tab is visible */
  private viewing: string | null = null;
  private visible = false;
  private onSeen: (convId: string) => void;
  private liveTimer: ReturnType<typeof setTimeout> | null = null;
  /** The conversation browser this connection watches (browser.watch) and at what size, and how to stop its frames */
  private browserWatch: { convId: string; width: number; height: number } | null = null;
  private stopFrames: (() => void) | null = null;
  /** The paired device this connection is from, null for a browser with the access token (see devices.ts) */
  readonly deviceId: string | null;

  constructor(socket: WebSocket, services: Services, onSeen: (convId: string) => void, deviceId: string | null) {
    this.deviceId = deviceId;
    this.socket = socket;
    this.services = services;
    this.onSeen = onSeen;
    socket.on("message", data => {
      try {
        this.handle(JSON.parse(String(data)) as ClientMessage);
      } catch (e) {
        console.error("Invalid WebSocket message", e);
      }
    });
  }

  send(msg: ServerMessage) {
    if (this.socket.readyState === this.socket.OPEN)
      this.socket.send(JSON.stringify(msg));
  }

  /** Cut the connection off */
  terminate() {
    this.socket.terminate();
  }

  close() {
    if (this.liveTimer)
      clearTimeout(this.liveTimer);
    this.stopFrames?.();
    this.stopFrames = null;
  }

  private handle(msg: ClientMessage) {
    switch (msg.type) {
      case "chat.watch":
        this.watching = typeof msg.convId === "string" ? msg.convId : null;
        this.watchFolders = [];
        this.sendLive();
        if (this.watching)
          void this.findWatchFolders(this.watching);
        break;
      case "view":
        this.viewing = typeof msg.convId === "string" ? msg.convId : null;
        this.visible = msg.visible === true;
        if (this.viewing && this.visible)
          this.onSeen(this.viewing);
        break;
      case "browser.watch":
        this.stopFrames?.();
        this.stopFrames = null;
        this.browserWatch = typeof msg.convId === "string" && typeof msg.width === "number" && typeof msg.height === "number" ? { convId: msg.convId, width: msg.width, height: msg.height } : null;
        this.attachBrowser();
        break;
      case "browser.input":
        if (typeof msg.convId === "string" && isBrowserInput(msg.input))
          browsers.get(msg.convId)?.input(msg.input).catch(() => { }); //eg. the page navigated away meanwhile
        break;
    }
  }

  /** Send the frames of the watched conversation's browser, if it is open */
  private attachBrowser() {
    const watch = this.browserWatch;
    const browser = watch && browsers.get(watch.convId);
    if (!watch || !browser || this.stopFrames)
      return;
    void browser.setSize(watch.width, watch.height).catch(() => { });
    this.stopFrames = browser.watch(frame => {
      if (this.socket.bufferedAmount < maxBufferedFrames)
        this.send({ type: "browser.frame", convId: watch.convId, frame });
    });
  }

  /** A conversation's browser opened, changed or closed */
  browserChanged(convId: string, state: BrowserState | null) {
    this.send({ type: "browser.state", convId, state });
    if (this.browserWatch?.convId !== convId)
      return;
    if (!state) {
      this.stopFrames?.();
      this.stopFrames = null;
    } else
      this.attachBrowser();
  }

  /** This browser shows the conversation in a visible tab */
  sees(convId: string) {
    return this.visible && this.viewing === convId;
  }

  /** The live state of a conversation changed */
  liveChanged(convId: string) {
    if (convId !== this.watching || this.liveTimer)
      return;
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null;
      this.sendLive();
    }, liveInterval);
  }

  private async findWatchFolders(convId: string) {
    try {
      const state = await readState();
      const workspace = state.workspaces.find(t => t.conversations.some(c => c.id === convId));
      const conv = workspace?.conversations.find(c => c.id === convId);
      const folders = workspace && conv ? await getConversationFolders(workspace, conv) : [];
      if (this.watching === convId) {
        this.watchFolders = folders;
        if (this.services.conversations.getLive(convId).partial)
          this.sendLive();
      }
    } catch (e) {
      console.error("Can't find the folders of a conversation", e);
    }
  }

  private sendLive() {
    if (!this.watching)
      return;
    const live = this.services.conversations.getLive(this.watching);
    this.send({
      type: "chat.live",
      convId: live.convId,
      running: live.running,
      partialHtml: live.partial ? renderMarkdown(live.partial, this.watchFolders) : "",
      partialThinkingHtml: live.partialThinking.trim() ? renderThinking(live.partialThinking, this.watchFolders) : "",
      activity: live.activity,
      error: live.error,
      queued: live.queued.map(message => ({ id: message.id, text: describeQueuedText(message.text), images: message.images, files: message.files })),
      requests: live.requests,
      transcriptVersion: live.transcriptVersion,
      suggestion: live.running ? "" : live.suggestion
    });
  }
}

/** Emits "seen" (convId) when a browser starts showing a conversation in a visible tab. Sends the runners' "attention"
    events to every browser as notify messages */
export class PushServer extends EventEmitter implements Viewers {
  private clients = new Set<Client>();
  private services: Services;
  private changedTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(services: Services) {
    super();
    this.services = services;
    services.conversations.on("live", (convId: string) => {
      for (const client of this.clients)
        client.liveChanged(convId);
    });
    for (const runner of [services.conversations, services.blockers, inboxEvents].filter(Boolean) as EventEmitter[])
      runner.on("attention", (workspaceId: string, convId: string, attention: Attention) => void this.notify(workspaceId, convId, attention));
    services.conversations.on("status", () => this.changed());
    services.blockers?.on("status", () => this.changed()); //a check started or ended
    stateEvents.on("changed", () => this.changed());
    draftEvents.on("changed", () => this.changed());
    inboxEvents.on("changed", () => this.changed()); //the cards and the statuses show the messages
    draftEvents.on("set", (workspaceId: string, convId: string, draft: SavedDraft) => {
      for (const client of this.clients)
        client.send({ type: "draft", workspaceId, convId, draft });
    });
    settingsEvents.on("changed", (settings: Settings) => {
      for (const client of this.clients)
        client.send({ type: "settings", settings });
    });
    pluginEvents.on("changed", () => {
      for (const client of this.clients)
        client.send({ type: "plugins" });
    });
    services.usage?.on("changed", (account: string, usage: UsageReport) => {
      for (const client of this.clients)
        client.send({ type: "usage", account, usage });
    });
    services.updates?.on("changed", (status: UpdateStatus) => {
      for (const client of this.clients)
        client.send({ type: "updates", status });
    });
    browsers.on("state", (convId: string, state: BrowserState | null) => {
      for (const client of this.clients)
        client.browserChanged(convId, state);
    });
    //Only the browsers with the access token answer pairing requests: a paired device can't let another one in
    services.devices?.on("requests", () => {
      const requests = services.devices!.getRequests();
      for (const client of this.clients)
        if (!client.deviceId)
          client.send({ type: "pairing.requests", requests });
    });
    services.devices?.on("changed", () => {
      for (const client of this.clients)
        client.send({ type: "devices" });
    });
    services.devices?.on("revoked", (deviceId: string) => {
      for (const client of [...this.clients])
        if (client.deviceId === deviceId)
          client.terminate();
    });
    restartEvents.on("request", (request: RestartRequest | null) => {
      for (const client of this.clients)
        client.send({ type: "restart.request", request });
    });
  }

  /** `deviceId`: the paired device the connection is from, null for a browser with the access token */
  add(socket: WebSocket, deviceId: string | null = null) {
    const client = new Client(socket, this.services, convId => this.emit("seen", convId), deviceId);
    this.clients.add(client);
    socket.on("close", () => {
      client.close();
      this.clients.delete(client);
    });
    socket.on("error", () => socket.terminate());
  }

  isSeen(convId: string) {
    return [...this.clients].some(client => client.sees(convId));
  }

  /** Tell every browser, with the names of the workspace and the conversation. Each browser decides whether to show it */
  private async notify(workspaceId: string, convId: string, attention: Attention) {
    try {
      const state = await readState();
      const workspace = state.workspaces.find(t => t.id === workspaceId);
      const conv = workspace?.conversations.find(c => c.id === convId);
      if (!workspace || !conv)
        return; //removed in the meantime
      const msg: NotifyMessage = { type: "notify", workspaceId, convId, kind: attention.kind, title: workspace.title, body: `${conv.name}: ${attention.text}` };
      for (const client of this.clients)
        client.send(msg);
    } catch (e) {
      console.error(`Cannot send a notification: ${(e as Error).message}`);
    }
  }

  private changed() {
    this.changedTimer ??= setTimeout(() => {
      this.changedTimer = null;
      for (const client of this.clients)
        client.send({ type: "changed" });
    }, changedInterval);
  }
}
