/* Stamps a build of the VS Code extension: writes vscode-extension/dist/build.json with Hooivork's version, the build
   id of the sources and the webview protocol (an ExtensionBuild, see src/server/vscodeextension.ts). Run by npm run
   build:vscode; build:vsix copies it next to the .vsix, where the backend reads it. The extension compares its own
   stamp with the backend's to see whether it is out of date (see "Keeping it up to date" in doc/vscode-extension.md) */

import { mkdirSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { expectedExtension, packageRoot } from "../src/server/vscodeextension.ts";

const dir = path.join(packageRoot, "vscode-extension", "dist");
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, "build.json"), JSON.stringify(expectedExtension()) + "\n");
