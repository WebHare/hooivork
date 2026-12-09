/* The welcome page, shown instead of the chat while there are no workspaces (a new installation). See "Welcome" in
   doc/ui.md */

import { useEffect, useState } from "react";
import { api, type API } from "../api.ts";
import type { NewWorkspacePrefill } from "./WorkspaceDialog.tsx";

type Welcome = Awaited<ReturnType<API["getWelcome"]>>;

export function WelcomePane({ onOpenPlugins, onNewWorkspace }: {
  onOpenPlugins: () => void;
  /** Open the New workspace dialog, filled in with `prefill` if given */
  onNewWorkspace: (prefill?: NewWorkspacePrefill) => void;
}) {
  const [welcome, setWelcome] = useState<Welcome | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stopped = false;
    api.getWelcome().then(w => !stopped && setWelcome(w), (e: Error) => !stopped && setError(e.message));
    return () => {
      stopped = true;
    };
  }, []);

  const homeFolder = welcome?.homeFolder;
  return (
    <div className="pane welcome">
      <div className="welcome__content">
        <h1>Welcome to Hooivork</h1>
        {welcome?.claude.problem && <div className="error welcome__claude" role="alert">
          <strong>Claude can probably not be started.</strong> {welcome.claude.problem}
        </div>}
        {welcome && !welcome.claude.problem && !welcome.claude.cliOnPath && <div className="hint welcome__claude">
          The <code>claude</code> command isn't installed (or not on the PATH), so you can't continue a conversation in a
          terminal. Conversations in Hooivork work without it.
        </div>}
        {error && <div className="error welcome__claude">{error}</div>}
        <ul>
          <li>
            Go to <a href="#" onClick={e => {
              e.preventDefault();
              onOpenPlugins();
            }}>Settings › Plugins</a> to enable the software you work with.
          </li>
          <li>
            Add a workspace to get started: a piece of work with its own folders, conversations and terminals.{" "}
            <a href="#" onClick={e => {
              e.preventDefault();
              onNewWorkspace();
            }}>Add a workspace</a>
            {homeFolder && <>, or <a href="#" onClick={e => {
              e.preventDefault();
              onNewWorkspace({ title: "Home", folders: [{ type: "folder", value: homeFolder }] });
            }}>set one up for your home folder</a> ({homeFolder})</>}.
          </li>
        </ul>
      </div>
    </div>
  );
}
