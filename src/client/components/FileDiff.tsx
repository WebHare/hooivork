/* The diff of the selected changed file of one entry of a git checkout's commit list (unstaged, staged or a commit), above
   the Claude conversation. The file is chosen in the changed files list (ChangedFiles). It is fetched again when
   `refreshKey` changes, but the backend only sends it when the file changed (its version: status and modification
   time), and what is shown stays until then, so a refresh doesn't flash. See "Folders and changes" in doc/ui.md */

import { useEffect, useRef, useState } from "react";
import { api } from "../api.ts";

interface Shown {
  /** The folder and the file the diff is for */
  key: string;
  /** The version the diff was made at, sent with the next request */
  version: string;
  diff: string;
}

export function FileDiff({ workspaceId, folder, source, file, refreshKey }: {
  workspaceId: string;
  /** The folder's id: a git checkout of the workspace */
  folder: string;
  /** The commit list entry: "unstaged", "staged" or a commit's id ("" for none) */
  source: string;
  /** The changed file, "" for none */
  file: string;
  refreshKey: string;
}) {
  const key = `${folder}\n${source}\n${file}`;
  const [shown, setShown] = useState<Shown>({ key: "", version: "", diff: "" });
  /** What is shown, if it is for this file */
  const current = shown.key === key ? shown : null;

  /** The number of the last request sent, and of the last request whose answer was shown */
  const sent = useRef(0);
  const applied = useRef(0);
  /** The folder and file the latest request is for */
  const latestKey = useRef("");

  useEffect(() => {
    if (!file || !source)
      return;
    const id = ++sent.current;
    latestKey.current = key;
    //A refresh doesn't cancel the request in flight (a busy conversation refreshes often, and that would keep the diff
    //from ever arriving). Instead an answer is shown only when it is for the file selected now and newer than the one
    //shown
    const show = (update: (previous: Shown) => Shown) => {
      if (id < applied.current || latestKey.current !== key)
        return;
      applied.current = id;
      setShown(update);
    };
    //Another file: nothing of the old one is sent as its version
    const knownVersion = shown.key === key ? shown.version : "";
    api.getChangedFileDiff({ workspaceId, folder, file, source, version: knownVersion }).then(result => show(previous => ({
      key,
      version: result.version,
      diff: result.diff ?? (previous.key === key ? previous.diff : "")
    })), (e: Error) => show(() => ({ key, version: "", diff: e.message })));
    // `shown` is read for the version the request was sent with, the effect runs when the file or the refresh key does
    // eslint-disable-next-line
  }, [workspaceId, folder, source, file, key, refreshKey]);

  return (
    <div className="pane diff">
      {file
        ? (current?.diff ?? "").split("\n").map((line, idx) => <div key={idx} className={`diff__line ${diffLineClass(line)}`}>{line || " "}</div>)
        : <div className="empty">Select a changed file in the list to see its diff</div>}
    </div>
  );
}

/** The style of a line of a diff */
function diffLineClass(line: string) {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("new file") || line.startsWith("deleted file") || line.startsWith("rename ") || line.startsWith("similarity "))
    return "diff__line--header";
  if (line.startsWith("@@"))
    return "diff__line--hunk";
  if (line.startsWith("+"))
    return "diff__line--add";
  if (line.startsWith("-"))
    return "diff__line--del";
  return "";
}
