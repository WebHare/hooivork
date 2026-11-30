/* The settings of a Claude conversation that you can choose, used by the backend (api.ts, which validates them) and
   the UI. See doc/conversations.md */

/** The permission modes you can choose. "" (not in the list) is Claude Code's default mode */
export const permissionModes: readonly string[] = ["auto", "acceptEdits", "plan", "dontAsk", "bypassPermissions"];

/** The models you can choose: [value, title]. "" (not in the list) is Claude Code's default model */
export const models: ReadonlyArray<readonly [string, string]> = [["fable", "Fable"], ["opus", "Opus"], ["sonnet", "Sonnet"], ["haiku", "Haiku"]];
