/* The chat fetching its items again when the pushed version changes (src/client/chat/versionedfetch.ts) */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createVersionedFetcher } from "../src/client/chat/versionedfetch.ts";

/** A fetch you answer by hand: each call waits until you resolve it */
function manualFetches() {
  const calls: Array<{ resolve: (version: number) => void; reject: (e: Error) => void }> = [];
  return {
    calls,
    fetch: () => new Promise<{ version: number }>((resolve, reject) => calls.push({ resolve: version => resolve({ version }), reject }))
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("one fetch at a time, versions that come in meanwhile are fetched when it's done", async () => {
  const { calls, fetch } = manualFetches();
  const results: number[] = [];
  const fetcher = createVersionedFetcher({ fetch, onResult: r => results.push(r.version), onError: e => assert.fail(e) });
  fetcher.want(1);
  fetcher.want(2);
  fetcher.want(3);
  assert.equal(calls.length, 1);
  calls[0].resolve(1);
  await settle();
  assert.equal(calls.length, 2, "fetches again for the newer version");
  calls[1].resolve(3);
  await settle();
  assert.deepEqual(results, [1, 3]);
  fetcher.want(3);
  assert.equal(calls.length, 2, "nothing to do: version 3 is there");
});

test("fetching right away (want(0)) and then learning the version costs one fetch, unless the version is newer", async () => {
  const { calls, fetch } = manualFetches();
  const results: number[] = [];
  const fetcher = createVersionedFetcher({ fetch, onResult: r => results.push(r.version), onError: e => assert.fail(e) });
  fetcher.want(0); //the chat opens
  fetcher.want(5); //the live state arrives while that fetch runs
  calls[0].resolve(5);
  await settle();
  assert.equal(calls.length, 1, "the fetch had version 5 already");
  assert.deepEqual(results, [5]);

  fetcher.want(5); //nothing new
  assert.equal(calls.length, 1);
  fetcher.want(7); //the transcript changed
  assert.equal(calls.length, 2, "a newer version is fetched");
  calls[1].resolve(7);
  await settle();
  assert.deepEqual(results, [5, 7]);
});

test("a fetch whose answer never comes doesn't hold up the next versions for ever", async () => {
  const { calls, fetch } = manualFetches();
  let time = 1000;
  const results: number[] = [];
  const fetcher = createVersionedFetcher({ fetch, onResult: r => results.push(r.version), onError: e => assert.fail(e), staleMs: 100, now: () => time });
  fetcher.want(1); //this one gets lost
  time += 50;
  fetcher.want(2);
  assert.equal(calls.length, 1, "still waiting for the first one");
  time += 100;
  fetcher.want(3);
  assert.equal(calls.length, 2, "the first one is stale: a new fetch");
  calls[1].resolve(3);
  await settle();
  calls[0].resolve(1); //a late answer of the stale fetch is ignored
  await settle();
  assert.deepEqual(results, [3]);
});

test("an error is reported, the next version tries again, and stop ends it all", async () => {
  const { calls, fetch } = manualFetches();
  const results: number[] = [];
  const errors: string[] = [];
  const fetcher = createVersionedFetcher({ fetch, onResult: r => results.push(r.version), onError: e => errors.push(e.message) });
  fetcher.want(1);
  calls[0].reject(new Error("lost"));
  await settle();
  assert.deepEqual(errors, ["lost"]);
  fetcher.want(2);
  assert.equal(calls.length, 2);
  fetcher.stop();
  calls[1].resolve(2);
  await settle();
  fetcher.want(3);
  assert.equal(calls.length, 2);
  assert.deepEqual(results, []);
});
