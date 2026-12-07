/* The messages on the WebSocket (/ws) between the browser and the backend. Everything else goes through the API
   (see server/api.ts) */

import type { Settings } from "./settings.ts";
import type { UsageReport } from "./usage.ts";
import type { UpdateStatus } from "./updates.ts";
import type { RestartRequest } from "./restart.ts";

/** Browser to backend */
export type ClientMessage =
  /** Push the live state of this Claude conversation (null: of none) */
  | { type: "chat.watch"; convId: string | null }
  /** The conversation (chat or terminal) the user has selected, and whether they can see it (the browser tab isn't
      hidden). Sent again when either changes. Showing a conversation in a visible tab marks it read */
  | { type: "view"; convId: string | null; visible: boolean }
  /** Push the output of this terminal from `offset` (-1: replay the log). One terminal is attached at a time per
      connection; attaching another one, or null, detaches the previous one. `attachId` comes back with the output, so
      the browser can tell it from output of an earlier attach that was still on its way */
  | { type: "term.attach"; terminal: { workspaceId: string; convId: string; offset: number; attachId: number } | null }
  /** The following apply to the attached terminal. open: start a shell (resume) unless one is running */
  | { type: "term.open"; cols: number; rows: number }
  | { type: "term.input"; data: string }
  | { type: "term.resize"; cols: number; rows: number };

/** Backend to browser */
export type ServerMessage =
  /** The workspaces, the conversations or their statuses changed: fetch the lists again */
  | { type: "changed" }
  /** The global settings were changed (in any browser) */
  | { type: "settings"; settings: Settings }
  /** Plugins were enabled, disabled or got other settings: fetch them (and the lists, which they describe) again */
  | { type: "plugins" }
  /** Claude's plan usage limits of an account ("" for the default account) were fetched again (see
      server/usage.ts) */
  | { type: "usage"; account: string; usage: UsageReport }
  /** The update status of Hooivork's own checkout changed (see server/updates.ts) */
  | { type: "updates"; status: UpdateStatus }
  /** Claude asked to restart the backend (the restart_hooivork tool), or that request was answered (null) */
  | { type: "restart.request"; request: RestartRequest | null }
  | ChatLiveMessage
  | TermDataMessage
  | { type: "term.error"; attachId: number; message: string }
  | NotifyMessage
  /** A draft was written by something else than a browser: Claude's draft_new_conversation tool (convId: the id of
      the new draft, "new-<hex>") or a fork. A browser shows it, unless it has changes of its own to that draft that it
      hasn't saved yet */
  | { type: "draft"; workspaceId: string; convId: string; draft: SavedDraft };

/** A draft as the backend stores it: the text, and the selection in it */
export interface SavedDraft {
  text: string;
  selectionStart: number;
  selectionEnd: number;
  selectionDirection: "forward" | "backward" | "none";
  /** A draft for a new conversation: its number, shown as "Draft #<number>", and when it was made */
  number?: number;
  created?: string;
  /** The files attached to a draft for a new conversation (by Claude's draft_new_conversation). Only the backend
      changes these */
  files?: DraftFile[];
  /** The title of a draft for a new conversation, shown instead of "Draft #<number>" (by `hooivork run --draft
      --title`). Only the backend sets it */
  name?: string;
}

/** A file attached to a draft for a new conversation: its name in the draft's folder, and its size in bytes */
export interface DraftFile {
  name: string;
  size: number;
}

/** Why a conversation or terminal wants the user's attention. input: a question or permission request (or a program
    in a terminal rang the bell). question: a turn ended with a question. done: a turn or command ended. error: it
    failed (or a blocker stopped). ended: a terminal's shell exited by itself. unblocked: a check found a blocker of
    the conversation resolved */
export type AttentionKind = "input" | "question" | "done" | "error" | "ended" | "unblocked";

/** Something happened that the user may want to know about. Sent to every browser; a browser shows it as a desktop
    notification if the user turned those on and isn't looking at Hooivork (see doc/notifications.md) */
export interface NotifyMessage {
  type: "notify";
  workspaceId: string;
  convId: string;
  kind: AttentionKind;
  /** The workspace's title */
  title: string;
  /** The conversation's name and what happened, eg. "Fix tests: Has a question: Which branch?" */
  body: string;
}

export interface ChatLiveMessage {
  type: "chat.live";
  convId: string;
  running: boolean;
  /** The assistant text that is streaming in, rendered */
  partialHtml: string;
  /** The summary of Claude's thinking that is streaming in, rendered as a thinking item (see renderThinking). Shown
      only with the setting showThinking. Optional: a backend from before it sends none */
  partialThinkingHtml?: string;
  /** What Claude is doing, eg. the name of the tool it's using */
  activity: string;
  error: string;
  /** Messages sent while the turn runs that Claude hasn't taken in yet, as typed, with the number of images and
      of other files sent along with each. `id` cancels one (the API's cancelQueuedMessage) */
  queued: Array<{ id: string; text: string; images: number; files: number }>;
  /** What Claude is waiting for: answer them with the API's answerRequest */
  requests: PendingRequest[];
  /** Fetch the chat items again (API getChat) when this differs from the version they were fetched with */
  transcriptVersion: number;
  /** Claude Code's guess at what the user will send next, from the end of the last turn. Empty while a turn runs */
  suggestion: string;
}

/** A tool call that waits for the user: questions Claude asks (its AskUserQuestion tool), or a tool that needs
    permission. `id` is the tool call's id */
export type PendingRequest = QuestionRequest | PermissionRequest;

export interface QuestionRequest {
  kind: "question";
  id: string;
  questions: Question[];
}

export interface Question {
  /** The full question. Answers are keyed by it */
  question: string;
  /** Short label, at most 12 characters */
  header: string;
  multiSelect: boolean;
  options: Array<{ label: string; description: string; preview?: string }>;
}

export interface PermissionRequest {
  kind: "permission";
  id: string;
  toolName: string;
  /** eg. "Claude wants to run npm test" */
  title: string;
  /** Why it is asked, if Claude Code said so */
  description: string;
  /** What the tool would do, rendered by the backend and escaped (safe to insert) */
  detailHtml: string;
  /** Don't make allowing the default choice */
  defaultToNo: boolean;
  /** What "Always allow" would do, one line per permission change Claude Code suggests (eg. "Allow Bash(npm
      test:*) in this folder (.claude/settings.local.json)"). Empty: there is no "Always allow" */
  alwaysAllow: string[];
}

export interface TermDataMessage {
  type: "term.data";
  attachId: number;
  /** Offset in the log after `data`: where to continue when attaching again */
  offset: number;
  data: string;
  /** A shell is running */
  live: boolean;
  /** Output before this data was skipped (the log was too large to replay, or it was replaced) */
  skipped: boolean;
  /** Only in the first message after attaching with offset -1: the size of the log at that moment. Everything up to
      there is a replay of old output */
  replayUntil: number | null;
}
