import assert from "node:assert/strict";
import { test } from "node:test";
import { shortenedPaths } from "../src/client/shortpath.ts";

test("a path is shortened by leaving out whole folders in the middle, keeping the last part", () => {
  assert.deepEqual(shortenedPaths("~/projects/whdata/moe/addons/webharedev_jsbridge"), [
    "~/projects/whdata/moe/addons/webharedev_jsbridge",
    "~/projects/…/moe/addons/webharedev_jsbridge",
    "~/projects/…/addons/webharedev_jsbridge",
    "~/…/addons/webharedev_jsbridge",
    "~/…/webharedev_jsbridge",
    "…/webharedev_jsbridge"
  ]);
  assert.deepEqual(shortenedPaths("/opt/x"), ["/opt/x", "/…/x", "…/x"]);
  assert.deepEqual(shortenedPaths("~"), ["~"]);
  assert.deepEqual(shortenedPaths("~/a/"), ["~/a/", "…/a/"]);
});
