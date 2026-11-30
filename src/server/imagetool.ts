/* Images for Claude: the show_image tool (see tools.ts), which puts an image file in the chat, and checking the
   images the user sends along with a message.

   show_image returns the image as an MCP image block. Claude Code writes it into the transcript as part of the tool
   result, and chatmodel.ts shows the image blocks of show_image results in the chat. */

import { tool } from "@anthropic-ai/claude-agent-sdk";
import { readFile, stat } from "node:fs/promises";
import * as path from "node:path";
import { z } from "zod";
import { maxImageBytes, maxPromptImages, type PromptImage } from "../shared/images.ts";

export { maxImageBytes };

/** Image types the Claude API accepts, by extension */
export const imageTypes: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp"
};

/** The image type of a file by its first bytes, or "" if it isn't one the Claude API accepts */
export function sniffImageType(bytes: Buffer): string {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  const start = bytes.subarray(0, 12).toString("latin1");
  if (start.startsWith("GIF87a") || start.startsWith("GIF89a"))
    return "image/gif";
  if (start.startsWith("RIFF") && start.slice(8, 12) === "WEBP")
    return "image/webp";
  return "";
}

/** Check the images sent along with a message (from the browser, so anything can be in there). The media type
    comes from the image's bytes, as the Claude API refuses an image whose type doesn't match them */
export function checkPromptImages(images: unknown): PromptImage[] {
  if (images === undefined)
    return [];
  if (!Array.isArray(images))
    throw new Error("Invalid images");
  if (images.length > maxPromptImages)
    throw new Error(`At most ${maxPromptImages} images per message`);
  return images.map((image: unknown) => {
    const data = (image as { data?: unknown } | null)?.data;
    if (typeof data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
      throw new Error("Invalid image data");
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > maxImageBytes)
      throw new Error(`An image is larger than ${maxImageBytes / 1024 / 1024} MB`);
    const mimeType = sniffImageType(bytes);
    if (!mimeType)
      throw new Error("Not a PNG, JPEG, GIF or WebP image");
    return { mimeType, data };
  });
}

/** Read an image for show_image. Relative paths are resolved against cwd */
export async function loadImage(file: string, cwd: string): Promise<{ mimeType: string; data: string }> {
  const fullPath = path.resolve(cwd, file);
  const mimeType = imageTypes[path.extname(fullPath).toLowerCase()];
  if (!mimeType)
    throw new Error(`Unsupported image type, use one of: ${Object.keys(imageTypes).join(", ")}`);
  const info = await stat(fullPath);
  if (!info.isFile())
    throw new Error(`Not a file: ${fullPath}`);
  if (info.size > maxImageBytes)
    throw new Error(`Image is larger than ${maxImageBytes / 1024 / 1024} MB`);
  return { mimeType, data: (await readFile(fullPath)).toString("base64") };
}

/** The show_image tool. cwd is the folder the turn runs in */
export function showImageTool(cwd: string) {
  return tool("show_image",
    "Show an image file (PNG, JPEG, GIF or WebP, at most 5 MB) to the user in the chat. You see the image too.",
    {
      path: z.string().describe("Path of the image file, absolute or relative to the working folder"),
      caption: z.string().optional().describe("Short caption shown below the image")
    },
    async ({ path: file, caption }) => {
      try {
        const image = await loadImage(file, cwd);
        return {
          content: [
            { type: "image", data: image.data, mimeType: image.mimeType },
            ...(caption ? [{ type: "text" as const, text: caption }] : [])
          ]
        };
      } catch (e) {
        return { content: [{ type: "text", text: (e as Error).message }], isError: true };
      }
    },
    { annotations: { readOnlyHint: true }, alwaysLoad: true }); //not deferred behind ToolSearch, so Claude knows it can show images
}
