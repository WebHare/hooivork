/* Asking the user to confirm something, eg. before deleting it. In the browser that is window.confirm. A VS Code
   webview can't show it (its sandbox has no modals: confirm() returns false without asking), so the VS Code host
   installs its own, which asks the extension to show a modal dialog (see vscode/host.ts) */

/** Asks `message` (its first line is the question, the rest the details) and resolves with whether the user agreed.
    `action` is the label of the button that agrees, eg. "Delete" */
export type Confirmer = (message: string, action: string) => Promise<boolean>;

let confirmer: Confirmer = message => Promise.resolve(window.confirm(message));

/** Let the host ask for confirmation. Install it before the UI renders */
export function setConfirmer(confirm: Confirmer) {
  confirmer = confirm;
}

/** Ask the user to confirm `message`, with `action` as the label of the button that agrees (where the host shows one) */
export function askConfirm(message: string, action = "OK"): Promise<boolean> {
  return confirmer(message, action);
}
