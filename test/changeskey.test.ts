/* When the changes above a conversation are fetched again (src/client/changeskey.ts) */

import assert from "node:assert/strict";
import { test } from "node:test";
import { getChangesRefreshKey, noChangeKeys, reportChangeKey, type ChangeKeys } from "../src/client/changeskey.ts";

/** Report keys as ChatPane does, and collect the distinct refresh keys (each one is a fetch of the changes) */
function fetches(reports: Array<[convId: string, key: string]>) {
  let state: ChangeKeys = noChangeKeys;
  const keys: string[] = [];
  for (const [convId, key] of reports) {
    if (!keys.length || keys.at(-1) !== getChangesRefreshKey(state, convId))
      keys.push(getChangesRefreshKey(state, convId)); //the selection itself (convId) changed
    state = reportChangeKey(state, convId, key);
    const refreshKey = getChangesRefreshKey(state, convId);
    if (keys.at(-1) !== refreshKey)
      keys.push(refreshKey);
  }
  return keys;
}

test("selecting a conversation fetches its changes once, not again for the chat's first keys", () => {
  assert.deepEqual(fetches([
    ["a", ""], //the chat has no live state yet
    ["a", "3/0/false"], //its first live state
    ["a", "3/0/false"]
  ]), ["a"]);
});

test("a change of the key after the first one fetches them again", () => {
  assert.deepEqual(fetches([
    ["a", ""],
    ["a", "3/0/false"],
    ["a", "4/0/true"], //a tool use
    ["a", "4/1/true"], //a permission request
    ["a", "5/0/false"] //the turn ended
  ]), ["a", "a/4/0/true", "a/4/1/true", "a/5/0/false"]);
});

test("switching: the previous conversation's key doesn't count for the next one", () => {
  assert.deepEqual(fetches([
    ["a", "3/0/false"],
    ["a", "4/0/false"],
    ["b", ""], //b is selected, the chat still says "" for it
    ["b", "9/0/false"],
    ["a", ""], //back to a: it starts again
    ["a", "4/0/false"]
  ]), ["a", "a/4/0/false", "b", "a"]);
});

test("nothing changed: the same state, so React skips the render", () => {
  const state = reportChangeKey(noChangeKeys, "a", "3/0/false");
  assert.equal(reportChangeKey(state, "a", "3/0/false"), state);
  assert.equal(reportChangeKey(state, "a", ""), state);
});
