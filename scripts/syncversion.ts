/* Gives the VS Code extension (vscode-extension/package.json) Hooivork's version. Run by npm version (the
   "version" script in package.json), so the version commit and tag include it. The VS Code plugin installs the
   extension when VS Code doesn't have this version of it yet (see doc/vscode-extension.md) */

import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const { version } = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as { version: string };
const file = new URL("vscode-extension/package.json", root);
const extension = readFileSync(file, "utf8");
writeFileSync(file, extension.replace(/^(  "version": )"[^"]*"/m, `$1${JSON.stringify(version)}`));
