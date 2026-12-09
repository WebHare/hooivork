/* The commit list of the selected git checkout, between the folder list and the changed files: the unstaged and the
   staged changes (when there are any), then the commits since the checkout's branch left origin/main (or origin/master),
   newest first. The selected entry's changed files show in ChangedFiles, and their diffs in FileDiff. See "Folders and
   changes" in doc/ui.md */

import { memo, useEffect, useRef, useState } from "react";
import { api, type CommitListInfo } from "../api.ts";
import { Grid, type GridColumn } from "./Grid.tsx";

/** An entry of the list. `key` is what selects it: "unstaged", "staged" or the commit's full id */
export interface CommitEntry {
  key: string;
  /** The short id of a commit, "" for the changes */
  sha: string;
  subject: string;
  /** The day the commit was made, "" for the changes */
  date: string;
}

export const unstagedKey = "unstaged";
export const stagedKey = "staged";

function toEntries(list: CommitListInfo): CommitEntry[] {
  const entries: CommitEntry[] = [];
  if (list.unstaged)
    entries.push({ key: unstagedKey, sha: "", subject: "Unstaged changes", date: "" });
  if (list.staged)
    entries.push({ key: stagedKey, sha: "", subject: "Staged changes", date: "" });
  for (const commit of list.commits)
    entries.push({ key: commit.id, sha: commit.id.slice(0, 7), subject: commit.subject, date: commit.date.slice(0, 10) });
  return entries;
}

/** The entries of a folder's commit list, fetched again when `refreshKey` changes. Until they are fetched for this
    folder, `entries` is null */
export function useCommitEntries(workspaceId: string, folder: string, refreshKey: string): { entries: CommitEntry[] | null; error: string } {
  const [fetched, setFetched] = useState<{ folderKey: string; entries: CommitEntry[]; error: string } | null>(null);
  /** A refresh doesn't cancel the request in flight (see FileDiff): the newest answer is shown, never an older one */
  const sent = useRef(0);
  const applied = useRef(0);
  const folderKey = `${workspaceId}\n${folder}`;

  useEffect(() => {
    if (!folder)
      return;
    const id = ++sent.current;
    const show = (result: { folderKey: string; entries: CommitEntry[]; error: string }) => {
      if (id < applied.current)
        return;
      applied.current = id;
      setFetched(result);
    };
    api.getCommitList({ workspaceId, folder }).then(
      list => show({ folderKey, entries: toEntries(list), error: "" }),
      (e: Error) => show({ folderKey, entries: [], error: e.message }));
  }, [workspaceId, folder, refreshKey]);

  return fetched?.folderKey === folderKey ? { entries: fetched.entries, error: fetched.error } : { entries: null, error: "" };
}

/** The key of the entry that is shown: the selected one if the list has it, otherwise the first one ("" for none) */
export function shownEntryKey(entries: CommitEntry[] | null, selected: string): string {
  if (!entries)
    return "";
  return entries.some(entry => entry.key === selected) ? selected : entries[0]?.key ?? "";
}

const columns: GridColumn<CommitEntry>[] = [
  { key: "sha", name: "Commit", width: 64, minWidth: 64, render: e => e.sha, title: e => e.sha },
  { key: "subject", name: "Summary", width: "1fr", minWidth: 100, render: e => e.subject, title: e => e.subject },
  { key: "date", name: "Date", width: 84, minWidth: 84, render: e => e.date }
];

function CommitListImpl({ entries, error, selected, onSelect }: {
  entries: CommitEntry[] | null;
  error: string;
  /** The key of the entry shown (see shownEntryKey) */
  selected: string;
  onSelect: (key: string) => void;
}) {
  return (
    <div className="pane">
      <div className="list">
        <Grid id="commits" columns={columns} rows={entries ?? []} rowKey={e => e.key} selected={selected} onSelect={onSelect}
          empty={error || (entries && !entries.length ? "No changes and no commits" : "")} />
      </div>
    </div>
  );
}

/** Memoized: it only renders again when its props change, so pass stable callbacks (see stablecallback.ts) */
export const CommitList = memo(CommitListImpl);
