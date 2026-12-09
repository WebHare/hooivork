/* Macros: named prompts that start a new conversation in a workspace, run with `hooivork run <macro> [text]` (see
   "Macros" in doc/settings.md). Their prompt is a template: {{text}} is replaced by the text given to the command.
   Used by the backend (validating the setting, running a macro) and the settings page (checking what you type) */

export interface Macro {
  /** What you type after `hooivork run`. Unique, case-insensitively */
  name: string;
  /** The workspace the conversation starts in */
  workspaceId: string;
  /** The prompt, with the template parameters (see macroParameters) */
  prompt: string;
}

/** The form of a macro's name: a letter or digit, then letters, digits, - and _ */
export const macroNamePattern = /^[a-z0-9][a-z0-9_-]*$/i;
export const maxMacroNameLength = 64;
export const maxMacroPromptLength = 100_000;

/** The parameters a prompt can use, as {{name}} */
export const macroParameters = ["text"] as const;

/** {{name}}, with spaces around the name allowed */
const parameterPattern = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** The form of a workspace id: a random UUID */
const workspaceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The names of the parameters the prompt uses, each once, in the order they first appear */
export function getMacroParameterNames(prompt: string): string[] {
  return [...new Set([...prompt.matchAll(parameterPattern)].map(match => match[1]))];
}

/** Whether the prompt uses {{text}}: only then can the macro be given a text */
export function macroUsesText(prompt: string) {
  return getMacroParameterNames(prompt).includes("text");
}

/** Why this macro can't be stored, or "" if it can. `others`: the other macros, whose names it can't have */
export function getMacroError(macro: Macro, others: readonly Macro[] = []): string {
  const { name, workspaceId, prompt } = macro ?? {};
  if (typeof name !== "string" || !name)
    return "A macro needs a name";
  if (name.length > maxMacroNameLength)
    return `A macro's name can be at most ${maxMacroNameLength} characters`;
  if (!macroNamePattern.test(name))
    return `'${name}' can't be a macro's name: use letters, digits, - and _, starting with a letter or digit`;
  if (others.some(other => other.name.toLowerCase() === name.toLowerCase()))
    return `There is already a macro named '${name}'`;
  if (typeof workspaceId !== "string" || !workspaceIdPattern.test(workspaceId))
    return `Choose the workspace of macro '${name}'`;
  if (typeof prompt !== "string" || !prompt.trim())
    return `Macro '${name}' needs a prompt`;
  if (prompt.length > maxMacroPromptLength)
    return `The prompt of macro '${name}' is too long`;
  const unknown = getMacroParameterNames(prompt).filter(param => !(macroParameters as readonly string[]).includes(param));
  if (unknown.length)
    return `The prompt of macro '${name}' uses ${unknown.map(param => `{{${param}}}`).join(", ")}: it can only use ${macroParameters.map(param => `{{${param}}}`).join(", ")}`;
  return "";
}

/** Why this list of macros can't be stored, or "" if it can */
export function getMacrosError(macros: readonly Macro[]): string {
  if (!Array.isArray(macros))
    return "The macros must be a list";
  for (const [index, macro] of macros.entries()) {
    const error = getMacroError(macro, macros.slice(0, index));
    if (error)
      return error;
  }
  return "";
}

/** The macro with this name (case-insensitively), if any */
export function findMacro(macros: readonly Macro[], name: string): Macro | undefined {
  return macros.find(macro => macro.name.toLowerCase() === name.toLowerCase());
}

/** The prompt with its parameters filled in. {{text}} becomes `text` ("" if none is given); what `text` contains
    isn't expanded again. A text for a macro whose prompt doesn't use {{text}} is an error, as it would get lost */
export function expandMacro(macro: Pick<Macro, "name" | "prompt">, { text = "" }: { text?: string } = {}): string {
  if (text && !macroUsesText(macro.prompt))
    throw new Error(`Macro '${macro.name}' doesn't take a text: its prompt has no {{text}}`);
  return macro.prompt.replace(parameterPattern, (match, param: string) => param === "text" ? text : match);
}
