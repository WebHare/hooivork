/* Vite only builds and serves the browser UI (src/client). The backend (src/server) is run by Node directly.
   In development the backend starts this dev server as a subprocess and proxies to it, see src/server/vite.ts */

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { hooivorkCommands } from "./vite.commands.ts";

export default defineConfig({
  plugins: [react(), hooivorkCommands()],
  build: {
    outDir: "dist/client",
    emptyOutDir: true
  },
  server: {
    host: "127.0.0.1",
    //The backend picks the port. Never take another one silently, the backend wouldn't know where to proxy to
    strictPort: true
  },
  clearScreen: false
});
