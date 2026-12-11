/* The show_page tool (see tools.ts): embeds a web page in the chat, eg. a WebHare launch link. The chat draws the
   page from the call's input (chatmodel.ts, client/chat/PageFrame.tsx), so the result only tells Claude what
   happened. See "Web pages in the chat" in doc/conversations.md */

import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { getOwnHosts } from "./config.ts";
import { checkPageUrl, pageHeightRange } from "../shared/pages.ts";

export function showPageTool() {
  return tool("show_page",
    "Embed a web page in the chat, in a frame the user can resize, reload, open in their browser or close. For a page or app the user should see or work in inline, eg. a WebHare launch link. You don't see the page yourself: use a browser tool for a screenshot.",
    {
      url: z.string().describe("The address: https:, or http: only for localhost"),
      title: z.string().optional().describe("Shown above the page. Defaults to the address's host"),
      height: z.number().optional().describe(`The height to start with, in CSS pixels (${pageHeightRange[0]}-${pageHeightRange[1]}, default 500)`),
      reloadable: z.boolean().optional().describe("False for a single-use link: the chat then never loads it again by itself, and offers no reload")
    },
    ({ url }) => {
      try {
        const checked = checkPageUrl(url, getOwnHosts());
        return Promise.resolve({
          content: [{ type: "text" as const, text: `Shown in the chat as an embedded page (${checked.origin}). The user can resize it, reload it, open it in their browser or close it. You can't see its contents.` }]
        });
      } catch (e) {
        return Promise.resolve({ content: [{ type: "text" as const, text: (e as Error).message }], isError: true });
      }
    },
    { annotations: { readOnlyHint: true }, alwaysLoad: true });
}
