/* Imported first by main.tsx, so it runs before anything reads localStorage */

/** Hooivork was called UniCoder before: move what this browser remembered under the old name. Also the keys
    react-resizable-panels stores for our layouts ("react-resizable-panels:unicoder.<id>...") */
function migrateLegacyStorage() {
  try {
    for (const oldKey of Object.keys(localStorage)) {
      const newKey = oldKey.replace(/^(react-resizable-panels:)?unicoder\./, "$1hooivork.");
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
