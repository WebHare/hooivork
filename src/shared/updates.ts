/* The update indicator in the toolbar: how Hooivork's own git checkout compares to its main branch (see
   server/updates.ts and "The update indicator" in doc/ui.md) */

/** updates: the main branch has commits the checkout doesn't have. dirty: no updates, but uncommitted changes.
    unmerged: no updates and everything committed, but there are commits that aren't on any main branch yet (they need
    an automerge or a pull request). uptodate: none of these */
export type UpdateState = "updates" | "dirty" | "unmerged" | "uptodate";

export interface UpdateCommit {
  /** The short id */
  id: string;
  subject: string;
  /** When it was committed (ISO date) */
  date: string;
}

export interface UpdateStatus {
  state: UpdateState;
  /** The checkout's folder */
  dir: string;
  /** The branch that is checked out, empty when HEAD is detached */
  branch: string;
  /** The short id of HEAD */
  head: string;
  /** The remote's URL (`origin`), empty without one */
  origin: string;
  /** The main branch it is compared with, eg. "origin/main". Empty when there is none: then updates can't be told */
  main: string;
  /** Commits on the main branch that the checkout doesn't have, newest first (at most a few, see behindCount) */
  behind: UpdateCommit[];
  behindCount: number;
  /** Commits of the checkout that aren't on any main branch of any remote, newest first (at most a few) */
  unmerged: UpdateCommit[];
  unmergedCount: number;
  /** The uncommitted changes, as `git status --short` lines (at most a few, see changedCount) */
  changed: string[];
  changedCount: number;
  /** Where the main branch is fetched from (the public HTTPS URL), empty when it isn't fetched */
  fetchUrl: string;
  /** When it was fetched last (ISO date), empty if not (yet) */
  fetched: string;
  /** Why the last fetch failed, empty if it didn't */
  fetchError: string;
  /** When the state was determined (ISO date) */
  checked: string;
}

/** The label of the indicator for each state */
export const updateLabels: Record<UpdateState, string> = {
  updates: "Updates available",
  dirty: "Dirty",
  unmerged: "Unmerged",
  uptodate: "Up-to-date"
};
