/* The folders of the selected workspace, above the changed files of the chat: the primary folder, the other folders and
   the work locations Claude listed for the conversation (worktrees), by path. Selecting one shows its changes (see ChangedFiles and "Folders
   and changes" in doc/ui.md) */

import { memo, useState } from "react";
import { api, type FolderRow } from "../api.ts";
import type { Run } from "../conversations.ts";
import { AddWorkLocation } from "./AddWorkLocation.tsx";
import { Grid, type GridColumn } from "./Grid.tsx";
import { PathText } from "./PathText.tsx";

function FolderListImpl({ taskId, convId, folders, selected, onSelect, run }: {
  /** The workspace's folders, or null while they're fetched */
  taskId: string;
  convId: string;
  folders: FolderRow[] | null;
  /** The id of the selected folder, "" for none */
  selected: string;
  onSelect: (id: string) => void;
  run: Run;
}) {
  const [adding, setAdding] = useState(false);
  const addItem = { label: "Add folder…", action: () => setAdding(true) };
  const columns: GridColumn<FolderRow>[] = [
    {
      key: "path", name: "Folder", width: "1fr", minWidth: 100, sortValue: f => f.id,
      render: f => f.error ? <span className="error">{f.error}</span> : <PathText path={f.path} />,
      title: f => f.error || f.path
    }
  ];

  return (
    <div className="pane">
      <div className="list">
        <Grid id="folders" columns={columns} rows={folders ?? []} rowKey={f => f.id} selected={selected} onSelect={onSelect}
          emptyMenu={() => taskId && convId ? [addItem] : []}
          menu={f => [
            ...f.error ? [] : [{ label: "Open in Terminal", action: () => void run(() => api.openFolderInTerminal({ taskId, folder: f.id })) }],
            ...convId ? [addItem] : [],
            ...f.kind === "worktree" ? [{ label: "Forget", action: () => void run(() => api.removeWorkLocation({ taskId, convId, location: f.id })) }] : []
          ]}
          empty={!taskId ? "Select a workspace" : folders ? "No folders" : ""} />
      </div>
      {adding && <AddWorkLocation taskId={taskId} convId={convId} onClose={() => setAdding(false)} />}
    </div>
  );
}

/** Memoized: it only renders again when its props change, so pass stable callbacks (see stablecallback.ts) */
export const FolderList = memo(FolderListImpl);
