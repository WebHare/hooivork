/* Tests for keeping the objects of list rows that didn't change (src/client/reuserows.ts) */

import assert from "node:assert/strict";
import { test } from "node:test";
import { reuseRows } from "../src/client/reuserows.ts";

const row = (id: string, name = id, blockers: Array<{ id: string }> = []) => ({ id, name, blockers });

test("nothing changed: the same array, so React renders nothing", () => {
  const previous = [row("a"), row("b", "b", [{ id: "x" }])];
  assert.equal(reuseRows(previous, structuredClone(previous)), previous);
});

test("only the rows that changed get a new object", () => {
  const previous = [row("a"), row("b", "b", [{ id: "x" }]), row("c")];
  const next = [row("new"), row("a", "renamed"), row("b", "b", [{ id: "y" }]), row("c")];
  const result = reuseRows(previous, next);
  assert.deepEqual(result, next);
  assert.equal(result[1], next[1]);
  assert.equal(result[2], next[2], "a nested change counts");
  assert.equal(result[3], previous[2]);
});

test("another order or fewer rows: a new array with the same objects", () => {
  const previous = [row("a"), row("b")];
  const swapped = reuseRows(previous, [row("b"), row("a")]);
  assert.notEqual(swapped, previous);
  assert.deepEqual(swapped.map(r => previous.indexOf(r)), [1, 0]);
  assert.deepEqual(reuseRows(previous, [row("a")]), [previous[0]]);
});

test("a field that was added or went away is a change", () => {
  const previous: Array<{ id: string; extra?: string }> = [{ id: "a" }, { id: "b", extra: "x" }];
  const next = [{ id: "a", extra: "x" }, { id: "b" }];
  const result = reuseRows(previous, next);
  assert.equal(result[0], next[0]);
  assert.equal(result[1], next[1]);
});
