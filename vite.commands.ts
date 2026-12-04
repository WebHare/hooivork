/* Makes Hooivork's own slash commands from src/hooivork.yaml available to the UI as the module
   "virtual:hooivork-commands" (typed in src/client/commands.d.ts): all commands, and for those that run in the browser
   (entrypoint client/…) their function, imported statically. A client entrypoint whose file or export doesn't exist
   fails the build. Server entrypoints are never imported here, so backend code can't end up in the bundle.
   See doc/commands.md */

import { readFileSync } from "node:fs";
import * as path from "node:path";
import type { Plugin } from "vite";
import YAML from "yaml";
import { parseEntrypoint, parseHooivorkConfig } from "./src/shared/commands.ts";

const virtualId = "virtual:hooivork-commands";
const resolvedId = "\0" + virtualId;
const srcDir = path.resolve(import.meta.dirname, "src");
const yamlFile = path.join(srcDir, "hooivork.yaml");

export function hooivorkCommands(): Plugin {
  return {
    name: "hooivork-commands",
    resolveId: id => id === virtualId ? resolvedId : null,
    load(id) {
      if (id !== resolvedId)
        return null;
      this.addWatchFile(yamlFile);
      const { commands } = parseHooivorkConfig(YAML.parse(readFileSync(yamlFile, "utf8"))).slashCommands;
      const imports: string[] = [];
      const client: string[] = [];
      for (const command of commands) {
        const entrypoint = parseEntrypoint(command.entrypoint);
        if (entrypoint.side !== "client")
          continue;
        const local = `command${imports.length}`;
        imports.push(`import { ${entrypoint.exportName} as ${local} } from ${JSON.stringify(path.join(srcDir, entrypoint.file))};`);
        client.push(`{ definition: ${JSON.stringify(command)}, run: ${local} }`);
      }
      return `${imports.join("\n")}\nexport const commands = ${JSON.stringify(commands)};\nexport const clientCommands = [${client.join(", ")}];\n`;
    },
    handleHotUpdate({ file, server }) {
      if (file === yamlFile) {
        const module = server.moduleGraph.getModuleById(resolvedId);
        if (module)
          server.moduleGraph.invalidateModule(module);
        server.ws.send({ type: "full-reload" });
        return [];
      }
    }
  };
}
