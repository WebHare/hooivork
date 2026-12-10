/* The changed files of one entry of the selected git checkout's commit list (see CommitList): the unstaged changes, the
   staged ones or a commit. Selecting one shows its diff (FileDiff). Fetched again when `source` or `refreshKey`
   changes. See "Folders and changes" in doc/ui.md */

import { memo, useEffect, useState } from "react";
import { api, type ChangedFile } from "../api.ts";
import { Grid, type GridColumn } from "./Grid.tsx";

function ChangedFilesImpl({ workspaceId, folder, source, selectedFile, onFileChange, refreshKey }: {
  workspaceId: string;
  /** The folder's id: a git checkout of the workspace */
  folder: string;
  /** The commit list entry whose files are listed: "unstaged", "staged" or a commit's id ("" for none) */
  source: string;
  /** The selected changed file, "" for none */
  selectedFile: string;
  onFileChange: (file: string) => void;
  /** Changes whenever the folder's changes may have changed (eg. after each tool use of the conversation) */
  refreshKey: string;
}) {
  const [files, setFiles] = useState<ChangedFile[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!source) {
      setFiles([]);
      setError("");
      return;
    }
    let stopped = false;
    api.getChangedFiles({ workspaceId, folder, source }).then(list => {
      if (!stopped) {
        setFiles(list);
        setError("");
      }
    }, (e: Error) => {
      if (!stopped) {
        setFiles([]);
        setError(e.message);
      }
    });
    return () => {
      stopped = true;
    };
  }, [workspaceId, folder, source, refreshKey]);

  const columns: GridColumn<ChangedFile>[] = [
    { key: "status", name: "Status", width: 56, minWidth: 56, render: f => f.status.trim() || "·", title: f => f.status },
    { key: "path", name: "File", width: "1fr", minWidth: 100, sortValue: f => f.path, render: f => f.path, title: f => f.from ? `${f.from} → ${f.path}` : f.path }
  ];

  return (
    <div className="pane">
      <div className="list">
        <Grid id="changes" columns={columns} rows={files ?? []} rowKey={f => f.path} selected={selectedFile} onSelect={onFileChange}
          empty={error || (files && !files.length ? "No changes" : "")} />
      </div>
    </div>
  );
}

/** Memoized: it only renders again when its props change, so pass stable callbacks (see stablecallback.ts) */
export const ChangedFiles = memo(ChangedFilesImpl);
