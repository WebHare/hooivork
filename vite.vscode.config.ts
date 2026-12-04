/* Builds the UI for the VS Code webview (src/client/vscode/main.tsx) into vscode-extension/media/: one script and
   one stylesheet with fixed names, which the extension puts in the webview's page. See doc/vscode-extension.md */

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { hooivorkCommands } from "./vite.commands.ts";

export default defineConfig({
  plugins: [react(), hooivorkCommands()],
  base: "./",
  //The icons and manifest in public/ are for the browser
  publicDir: false,
  build: {
    outDir: "vscode-extension/media",
    emptyOutDir: true,
    cssCodeSplit: false,
    //Loaded from disk, size hardly matters
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      input: "src/client/vscode/main.tsx",
      output: {
        entryFileNames: "webview.js",
        chunkFileNames: "webview-[name].js",
        assetFileNames: "webview[extname]"
      }
    }
  }
});
