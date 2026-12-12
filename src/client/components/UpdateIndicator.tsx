/* The update indicator in the toolbar, left of the Settings button: how Hooivork's own git checkout compares to its
   main branch (see server/updates.ts and "The update indicator" in doc/ui.md). Clicking it opens a popup with the
   details. Hidden when Hooivork doesn't run from a git checkout */

import { useEffect, useRef, useState } from "react";
import { updateLabels, type UpdateCommit, type UpdateState, type UpdateStatus } from "../../shared/updates.ts";
import { refreshUpdateStatus, useUpdateStatus } from "../updates.ts";

const explanations: Record<UpdateState, string> = {
  updates: "The main branch has commits that this checkout doesn't have. Pull (or rebase onto) the main branch and restart Hooivork to get them.",
  dirty: "There are no updates, but this checkout has uncommitted changes.",
  unmerged: "Everything is committed, but some commits aren't on the main branch of any remote yet: automerge them or create a pull request.",
  uptodate: "This checkout has everything on the main branch, no uncommitted changes and no commits of its own."
};

function formatAgo(iso: string, now: number) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
}

function Commits({ title, commits, count }: { title: string; commits: UpdateCommit[]; count: number }) {
  if (!count)
    return null;
  return (
    <div className="updates__section">
      <div className="updates__sectionhead">{title}</div>
      <ul className="updates__list">
        {commits.map(c => <li key={c.id} title={new Date(c.date).toLocaleString()}><code>{c.id}</code> {c.subject}</li>)}
        {count > commits.length && <li className="hint">and {count - commits.length} more</li>}
      </ul>
    </div>
  );
}

function UpdatePopup({ status }: { status: UpdateStatus }) {
  const [refreshing, setRefreshing] = useState(false);
  const now = Date.now();

  const refresh = async () => {
    setRefreshing(true);
    try {
      await refreshUpdateStatus();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="updates__popup" role="dialog" aria-label="Hooivork updates">
      <div className="updates__head">
        <strong>{updateLabels[status.state]}</strong>
      </div>
      <div>{explanations[status.state]}</div>
      <dl className="updates__facts">
        <dt>Checkout</dt><dd>{status.dir}</dd>
        <dt>Branch</dt><dd>{status.branch || "(detached HEAD)"} at <code>{status.head}</code></dd>
        {status.origin && <><dt>Origin</dt><dd>{status.origin}</dd></>}
        <dt>Compared with</dt><dd>{status.main || "no main branch: can't tell whether there are updates"}</dd>
        <dt>Fetched</dt>
        <dd>{status.fetchUrl
          ? <>{status.fetched ? formatAgo(status.fetched, now) : "not yet"} from {status.fetchUrl}</>
          : "Not fetched automatically (only a checkout of GitHub's WebHare/hooivork is)"}</dd>
      </dl>
      {status.fetchError && <div className="updates__error">Fetching failed: {status.fetchError}</div>}
      <Commits title={`On ${status.main}, not in this checkout`} commits={status.behind} count={status.behindCount} />
      <Commits title="In this checkout, not on a main branch" commits={status.unmerged} count={status.unmergedCount} />
      {status.changedCount > 0 && (
        <div className="updates__section">
          <div className="updates__sectionhead">Uncommitted changes</div>
          <ul className="updates__list">
            {status.changed.map(line => <li key={line}><code>{line}</code></li>)}
            {status.changedCount > status.changed.length && <li className="hint">and {status.changedCount - status.changed.length} more</li>}
          </ul>
        </div>
      )}
      <div className="updates__foot">
        <span className="hint">Checked {formatAgo(status.checked, now)}</span>
        <button type="button" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? "Checking…" : "Check now"}</button>
      </div>
    </div>
  );
}

export function UpdateIndicator() {
  const status = useUpdateStatus();
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  //Clicking elsewhere closes the popup
  useEffect(() => {
    if (!open)
      return;
    const onDown = (e: MouseEvent) => {
      if (!container.current?.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  if (!status)
    return null;

  return (
    <div className="updates" ref={container} onKeyDown={e => {
      if (e.key === "Escape" && open) {
        e.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <button type="button" ref={trigger} className={`updates__pill updates__pill--${status.state}`} aria-haspopup="dialog" aria-expanded={open}
        title="How Hooivork's own checkout compares to its main branch"
        onClick={() => {
          if (!open)
            void refreshUpdateStatus().catch(() => { });
          setOpen(!open);
        }}>
        <span className="updates__dot" />
        {updateLabels[status.state]}
      </button>
      {open && <UpdatePopup status={status} />}
    </div>
  );
}
