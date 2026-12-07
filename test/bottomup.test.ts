/* Drawing a chat bottom up: which entries are drawn (src/client/chat/bottomup.ts) */

import assert from "node:assert/strict";
import { test } from "node:test";
import { batchSize, clampFirst, getEarlierFirst, getFirstIncluding, getInitialFirst, needsEarlier } from "../src/client/chat/bottomup.ts";

test("a chat opens with the last batch, a short one with everything", () => {
  assert.equal(getInitialFirst(150), 150 - batchSize);
  assert.equal(getInitialFirst(batchSize), 0);
  assert.equal(getInitialFirst(3), 0);
  assert.equal(getInitialFirst(0), 0);
});

test("scrolling up adds a batch at a time, and stops at the first entry", () => {
  assert.equal(getEarlierFirst(100), 100 - batchSize);
  assert.equal(getEarlierFirst(5), 0);
  assert.equal(getEarlierFirst(0), 0);
});

test("a link to an entry draws down to it, in whole batches", () => {
  assert.equal(getFirstIncluding(100, 120), 100, "drawn already");
  assert.equal(getFirstIncluding(100, 100), 100);
  assert.equal(getFirstIncluding(100, 99), 100 - batchSize);
  assert.equal(getFirstIncluding(100, 100 - batchSize), 100 - batchSize);
  assert.equal(getFirstIncluding(100, 100 - batchSize - 1), 100 - 2 * batchSize);
  assert.equal(getFirstIncluding(100, 0), 0);
});

test("a chat that got shorter still draws at least its last batch", () => {
  assert.equal(clampFirst(40, 200), 40, "longer: what was drawn stays drawn");
  assert.equal(clampFirst(40, 50), 50 - batchSize);
  assert.equal(clampFirst(40, 10), 0);
});

test("a batch more is drawn while less than a screen is drawn above what you see", () => {
  const screen = { clientHeight: 500 };
  assert.equal(needsEarlier(40, { ...screen, scrollTop: 499, scrollHeight: 3000 }, false), true);
  assert.equal(needsEarlier(40, { ...screen, scrollTop: 500, scrollHeight: 3000 }, false), false);
  assert.equal(needsEarlier(0, { ...screen, scrollTop: 0, scrollHeight: 3000 }, false), false, "nothing earlier");
  //At the bottom it counts what is above the bottom screen, wherever it is scrolled now
  assert.equal(needsEarlier(40, { ...screen, scrollTop: 0, scrollHeight: 999 }, true), true);
  assert.equal(needsEarlier(40, { ...screen, scrollTop: 0, scrollHeight: 1000 }, true), false);
});
