/* The WebSocket side of the backend: pushes what changes by itself to the browser (streaming chat text, terminal
   output, "the lists changed") and takes the terminal's input. The messages are described in shared/protocol.ts */

import { EventEmitter } from "node:events";
import type { WebSocket } from "ws";
import type { ClientMessage, NotifyMessage, SavedDraft, ServerMessage } from "../shared/protocol.ts";
import type { Attention } from "./attention.ts";
import { renderMarkdown, renderThinking } from "./chatmodel.ts";
import { getConversationFolders } from "./filelinks.ts";
import type { Services } from "./api.ts";
import { pluginEvents } from "./plugins.ts";
import { settingsEvents, type Settings } from "./settings.ts";
import { getConversation, getWorkspace, readState, stateEvents } from "./state.ts";
import { draftEvents } from "./drafts.ts";
import type { TerminalRef } from "./terminals.ts";
import type { Viewers } from "./unread.ts";
import type { UsageReport } from "../shared/usage.ts";
import type { UpdateStatus } from "../shared/updates.ts";
import type { RestartRequest } from "../shared/restart.ts";
import { restartEvents } from "./restart.ts";

/** Streaming text arrives per token: don't render and send it more often than this */
const liveInterval = 100;
/** "changed" often comes in bursts */
const changedInterval = 50;

interface Attachment {
  ref: TerminalRef;
  attachId: number;
  closed: boolean;
}

class Client {
  private socket: WebSocket;
  private services: Services;
  private watching: string | null = null;
  /** The work folders of the watched conversation, to resolve links to files in the streaming text */
  private watchFolders: readonly string[] = [];
  /** The conversation the user has selected (chat or terminal), and whether the browser tab is visible */
  private viewing: string | null = null;
  private visible = false;
  private onSeen: (convId: string) => void;
  private liveTimer: ReturnType<typeof setTimeout> | null = null;
  private attachment: Attachment | null = null;

  constructor(socket: WebSocket, services: Services, onSeen: (convId: string) => void) {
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

  close() {
    this.detach();
    if (this.liveTimer)
      clearTimeout(this.liveTimer);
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
      case "term.attach":
        this.detach();
        if (msg.terminal) {
          const { workspaceId, convId, offset, attachId } = msg.terminal;
          this.attachment = { ref: { workspaceId, convId }, attachId, closed: false };
          void this.pump(this.attachment, Number(offset));
        }
        break;
      case "term.open": {
        const attachment = this.attachment;
        if (attachment) {
          this.openTerminal(attachment, Number(msg.cols), Number(msg.rows)).catch((e: Error) => {
            this.send({ type: "term.error", attachId: attachment.attachId, message: e.message });
          });
        }
        break;
      }
      case "term.input":
        if (this.attachment)
          this.services.terminals.write(this.attachment.ref, String(msg.data));
        break;
      case "term.resize":
        if (this.attachment)
          this.services.terminals.resize(this.attachment.ref, Number(msg.cols), Number(msg.rows));
        break;
    }
  }

  /** Start (resume) the shell of the attached terminal. Not when it, or its workspace, is archived: that is read-only */
  private async openTerminal(attachment: Attachment, cols: number, rows: number) {
    const state = await readState();
    const conv = getConversation(state, attachment.ref.workspaceId, attachment.ref.convId);
    if (getWorkspace(state, attachment.ref.workspaceId).archived)
      throw new Error("This workspace is archived: unarchive it to resume the terminal");
    if (conv.archived)
      throw new Error("This terminal is archived: unarchive it to resume it");
    await this.services.terminals.open(attachment.ref, { cols, rows });
  }

  private detach() {
    if (this.attachment)
      this.attachment.closed = true;
    this.attachment = null;
  }

  /** Keep sending the terminal's output until it's detached */
  private async pump(attachment: Attachment, offset: number) {
    const { terminals } = this.services;
    try {
      //When replaying, tell how much of the log exists already. See TermDataMessage.replayUntil
      let replayUntil = offset < 0 ? (await terminals.getStatus(attachment.ref)).size : null;
      let lastLive: boolean | null = null;
      while (!attachment.closed) {
        const result = await terminals.read(attachment.ref, offset, 20_000);
        if (attachment.closed)
          return;
        if (result.data || result.skipped || result.live !== lastLive || replayUntil !== null)
          this.send({ type: "term.data", attachId: attachment.attachId, ...result, replayUntil });
        replayUntil = null;
        lastLive = result.live;
        offset = result.offset;
      }
    } catch (e) {
      if (!attachment.closed)
        this.send({ type: "term.error", attachId: attachment.attachId, message: (e as Error).message });
    }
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
      queued: live.queued.map(message => ({ id: message.id, text: message.text, images: message.images, files: message.files })),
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
    for (const runner of [services.conversations, services.terminals, services.blockers].filter(Boolean) as EventEmitter[])
      runner.on("attention", (workspaceId: string, convId: string, attention: Attention) => void this.notify(workspaceId, convId, attention));
    services.conversations.on("status", () => this.changed());
    services.terminals.on("status", () => this.changed());
    services.blockers?.on("status", () => this.changed()); //a check started or ended
    stateEvents.on("changed", () => this.changed());
    draftEvents.on("changed", () => this.changed());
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
    restartEvents.on("request", (request: RestartRequest | null) => {
      for (const client of this.clients)
        client.send({ type: "restart.request", request });
    });
  }

  add(socket: WebSocket) {
    const client = new Client(socket, this.services, convId => this.emit("seen", convId));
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
