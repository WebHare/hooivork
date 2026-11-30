/* The show_image tool (see tools.ts): it puts an image file in the chat.

   The image is returned as an MCP image block. Claude Code writes it into the transcript as part of the tool result,
   and chatmodel.ts shows the image blocks of show_image results in the chat. */

import { tool } from "@anthropic-ai/claude-agent-sdk";
import { readFile, stat } from "node:fs/promises";
import * as path from "node:path";
import { z } from "zod";

/** Image types the Claude API accepts, by extension */
export const imageTypes: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp"
};

/** The API refuses larger images */
export const maxImageBytes = 5 * 1024 * 1024;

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
