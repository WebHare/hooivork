/* What runs: the details on the About page of the Settings dialog, which Claude gets with the about_hooivork tool */

import { readFileSync } from "node:fs";
import { homeDir } from "./config.ts";
import { canRestart } from "./restart.ts";

/** Hooivork's version, from its package.json (one level above src/ or dist/). Read once: the version that runs, also
    after an update on disk */
const hooivorkVersion = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;
const backendStarted = new Date().toISOString();

export function getAbout() {
  return {
    version: hooivorkVersion,
    nodeVersion: process.version,
    dataDir: homeDir,
    /** When this backend process started (ISO): it changes when the backend restarts */
    startedAt: backendStarted,
    /** Whether the backend can restart itself, see restartBackend */
    canRestart: canRestart()
  };
}
