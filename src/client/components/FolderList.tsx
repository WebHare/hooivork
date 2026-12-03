/* The folders of the selected workspace, above the changed files of the chat: the primary folder, the other folders and
   the work locations Claude listed (worktrees), by path. Selecting one shows its changes (see ChangedFiles and "Folders
   and changes" in doc/ui.md) */

import { api, type FolderRow } from "../api.ts";
import type { Run } from "../conversations.ts";
import { Grid, type GridColumn } from "./Grid.tsx";
import { PathText } from "./PathText.tsx";

export function FolderList({ taskId, folders, selected, onSelect, run }: {
  /** The workspace's folders, or null while they're fetched */
  taskId: string;
  folders: FolderRow[] | null;
  /** The id of the selected folder, "" for none */
  selected: string;
  onSelect: (id: string) => void;
  run: Run;
}) {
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
          menu={f => f.error ? [] : [{ label: "Open in Terminal", action: () => void run(() => api.openFolderInTerminal({ taskId, folder: f.id })) }]}
          empty={!taskId ? "Select a workspace" : folders ? "No folders" : ""} />
      </div>
    </div>
  );
}
