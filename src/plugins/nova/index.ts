/* Nova plugin: adds Nova as an editor that files are opened in from the chat (Open in editor), through Nova's URL
   scheme. It has no settings. See doc/plugins.md */

import type { Plugin } from "../../server/plugins.ts";

export const title = "Nova";
export const description = "Open files from the chat in Nova (Open in editor)";

export function createPlugin(): Plugin {
  return {
    name: "nova",
    editors: [
      {
        id: "nova",
        title: "Nova",
        url: "nova://open?path={pathParam}",
        lineUrl: "nova://open?path={pathParam}&line={line}"
      }
    ]
  };
}
