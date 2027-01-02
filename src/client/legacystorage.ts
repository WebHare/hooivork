/* Imported first by main.tsx, so it runs before anything reads localStorage */

/** The keys that were named after tasks, from before the code called workspaces workspaces too: the selected
    workspace and the column layout of the workspace list */
const renamedKeys: Record<string, string> = {
  "hooivork.task": "hooivork.workspace",
  "hooivork.grid.tasks": "hooivork.grid.workspaces"
};

/** What was remembered for the todo lists that workspaces had until January 2027: it is removed */
const removedKeys = /^(hooivork\.(todos\.|grid\.todos$)|react-resizable-panels:(columns-conversations-todos|vscode-wide-conversations)(:|$))/;

/** Hooivork was called UniCoder before: move what this browser remembered under the old name. Also the keys
    react-resizable-panels stores for our layouts ("react-resizable-panels:unicoder.<id>..."). And the keys that were
    named after tasks (renamedKeys) */
function migrateLegacyStorage() {
  try {
    for (const oldKey of Object.keys(localStorage)) {
      if (removedKeys.test(oldKey)) {
        localStorage.removeItem(oldKey);
        continue;
      }
      const hooivorkKey = oldKey.replace(/^(react-resizable-panels:)?unicoder\./, "$1hooivork.");
      const newKey = renamedKeys[hooivorkKey] ?? hooivorkKey;
      if (newKey === oldKey)
        continue;
      const value = localStorage.getItem(oldKey);
      if (value !== null && localStorage.getItem(newKey) === null)
        localStorage.setItem(newKey, value);
      localStorage.removeItem(oldKey);
    }
  } catch {
    //nothing remembered then
  }
}

migrateLegacyStorage();
