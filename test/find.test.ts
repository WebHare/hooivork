/* Finding text in a chat (src/client/chat/find.ts): the parts that need no DOM */

import assert from "node:assert/strict";
import { test } from "node:test";
import { findPositions, getStartHit, locate, normalizeSpaces, sampleIndexes, toLowerCaseInPlace } from "../src/client/chat/find.ts";

test("finds every hit, without overlaps, matching case only when asked", () => {
  assert.deepEqual(findPositions("Folder, folder", "folder", false), [0, 8]);
  assert.deepEqual(findPositions("Folder, folder", "folder", true), [8]);
  assert.deepEqual(findPositions("Folder, folder", "FOLDER", false), [0, 8]);
  assert.deepEqual(findPositions("aaaa", "aa", false), [0, 2]);
  assert.deepEqual(findPositions("a.b axb", "a.b", false), [0], "the text itself, not a pattern");
  assert.deepEqual(findPositions("text", "", false), []);
});

test("a space also finds a line break or non-breaking space", () => {
  const text = normalizeSpaces("the\nselected\u00a0folder");
  assert.deepEqual(findPositions(text, "the selected folder", false), [0]);
  assert.deepEqual(findPositions(text, "selected\u00a0folder", true), [4]);
});

test("lower case keeps every character in its place", () => {
  assert.equal(toLowerCaseInPlace("İstanbul A").length, "İstanbul A".length);
  assert.deepEqual(findPositions("İİ Folder", "folder", false), [3]);
});

test("a position in consecutive texts: a start belongs to the next text, an end to the one it ends in", () => {
  assert.deepEqual(locate([3, 4, 2], 3, false), { index: 1, offset: 0 });
  assert.deepEqual(locate([3, 4, 2], 3, true), { index: 0, offset: 3 });
  assert.deepEqual(locate([3, 4, 2], 9, true), { index: 2, offset: 2 });
  assert.deepEqual(locate([3, 0, 2], 3, false), { index: 2, offset: 0 }, "past an empty text");
});

test("starts at the last hit above the bottom of the view, or else the first", () => {
  const bottoms = [10, 20, 20, 30, 40];
  const start = (bottom: number) => getStartHit(bottoms.length, i => bottoms[i], bottom);
  assert.equal(start(25), 2);
  assert.equal(start(30), 3);
  assert.equal(start(100), 4);
  assert.equal(start(5), 0, "all below: the first");
  assert.equal(getStartHit(0, () => 0, 100), -1);
});

test("samples many hits evenly", () => {
  assert.deepEqual(sampleIndexes(3, 5), [0, 1, 2]);
  assert.deepEqual(sampleIndexes(10, 5), [0, 2, 4, 6, 8]);
});
