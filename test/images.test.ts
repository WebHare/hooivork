/* Tests for show_image: loading the image and showing its result in the chat */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { renderImageResult } from "../src/server/chatmodel.ts";
import { loadImage, maxImageBytes } from "../src/server/imagetool.ts";

const dir = mkdtempSync(path.join(os.tmpdir(), "hooivork-images-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("loadImage reads supported images relative to the working folder", async () => {
  writeFileSync(path.join(dir, "a.PNG"), "png bytes");
  assert.deepEqual(await loadImage("a.PNG", dir), { mimeType: "image/png", data: Buffer.from("png bytes").toString("base64") });
  assert.equal((await loadImage(path.join(dir, "a.PNG"), "/")).mimeType, "image/png");
});

test("loadImage refuses other files", async () => {
  writeFileSync(path.join(dir, "a.svg"), "<svg/>");
  await assert.rejects(loadImage("a.svg", dir), /Unsupported image type/);
  await assert.rejects(loadImage("missing.png", dir), /ENOENT/);
  writeFileSync(path.join(dir, "big.jpg"), Buffer.alloc(maxImageBytes + 1));
  await assert.rejects(loadImage("big.jpg", dir), /larger than/);
});

const image = (media_type: string, data: string) => ({ type: "image", source: { type: "base64", media_type, data } });

test("renderImageResult shows images and an escaped caption", () => {
  assert.equal(renderImageResult([image("image/png", "iVBORw0K"), { type: "text", text: "a <b>caption</b>" }]),
    `<figure class="chat-image"><img src="data:image/png;base64,iVBORw0K" alt=""><figcaption>a &#60;b&#62;caption&#60;/b&#62;</figcaption></figure>`);
});

test("renderImageResult ignores results without valid images", () => {
  assert.equal(renderImageResult("text result"), "");
  assert.equal(renderImageResult([{ type: "text", text: "Unsupported image type" }]), "");
  assert.equal(renderImageResult([image("image/svg+xml", "PHN2Zz4=")]), "");
  assert.equal(renderImageResult([image("image/png", `x" onerror="alert(1)`)]), "");
});
