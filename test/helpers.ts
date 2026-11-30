/* Helpers for tests that run conversations, with the fake Claude (conversations.test.ts) or the real one (live/) */

import { EventEmitter } from "node:events";
import type { ConversationRunner, LiveState } from "../src/server/conversations.ts";

export type { LiveState };

/** Wait until the conversation's live state matches. Rejects after `timeoutMs` */
export function until(runner: ConversationRunner, convId: string, match: (live: LiveState) => boolean, what = "the expected state", timeoutMs = 2000): Promise<LiveState> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const live = runner.getLive(convId);
      if (!match(live))
        return false;
      runner.off("live", onLive);
      clearTimeout(timer);
      resolve(live);
      return true;
    };
    const onLive = (id: string) => id === convId && check();
    const timer = setTimeout(() => {
      runner.off("live", onLive);
      reject(new Error(`Timed out waiting for ${what}: ${JSON.stringify(runner.getLive(convId))}`));
    }, timeoutMs);
    runner.on("live", onLive);
    check();
  });
}

/** Stands in for the browsers (the push server): which conversations someone is looking at */
export class FakeViewers extends EventEmitter {
  seen = new Set<string>();
  isSeen(convId: string) {
    return this.seen.has(convId);
  }
  look(convId: string) {
    this.seen.add(convId);
    this.emit("seen", convId);
  }
}

/** Retry `check` until it stops throwing: for what happens asynchronously, like the unread flag or a shell's output */
export async function eventually(check: () => Promise<void>, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (e) {
      if (Date.now() > deadline)
        throw e;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
}
