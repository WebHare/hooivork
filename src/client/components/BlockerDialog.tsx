/* The properties of a blocker: what it waits for, the instructions of its check and its schedule (which you can
   change), how often it was checked and the tokens and cost of all checks, and the history of its checks. Opening
   a check shows everything it did, as a chat, for debugging. See "Blockers" in doc/conversations.md */

import { useEffect, useRef, useState } from "react";
import { api, type ChatItem } from "../api.ts";
import "../chat/chat.css";
import { formatDate, type ConversationItem, type Run } from "../conversations.ts";
import { useSettings } from "../settings.ts";
import type { BlockerRow } from "./BlockerBar.tsx";
import { describeOutcome } from "./BlockerBar.tsx";
import { Field } from "./Dialog.tsx";

type CheckRecord = Awaited<ReturnType<typeof api.listBlockerChecks>>[number];

const stateLabels: Record<string, string> = {
  proposed: "Proposed by Claude, not accepted yet",
  active: "Being checked",
  resolved: "Resolved",
  stopped: "Stopped: it reached the maximum number of checks"
};

const formatNumber = (n: number) => n.toLocaleString();
const formatCost = (usd: number) => `$${usd.toFixed(usd < 1 ? 4 : 2)}`;

function formatDuration(ms: number) {
  if (!ms)
    return "";
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function totalTokens(tokens: CheckRecord["tokens"]) {
  return tokens.input + tokens.output + tokens.cacheRead + tokens.cacheCreation;
}

export function BlockerDialog({ conversation, blocker, run, onClose }: { conversation: ConversationItem; blocker: BlockerRow; run: Run; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const ids = { workspaceId: conversation.workspaceId, convId: conversation.id, blockerId: blocker.id };
  const [summary, setSummary] = useState(blocker.summary);
  const [checkPrompt, setCheckPrompt] = useState(blocker.checkPrompt);
  const [interval, setInterval] = useState(String(blocker.firstInterval));
  const [maxInterval, setMaxInterval] = useState(String(blocker.maxInterval));
  const [error, setError] = useState("");
  const [checks, setChecks] = useState<CheckRecord[] | null>(null);
  const [openCheck, setOpenCheck] = useState("");
  const [checkItems, setCheckItems] = useState<ChatItem[] | null>(null);
  const { showThinking } = useSettings();
  const changed = summary !== blocker.summary || checkPrompt !== blocker.checkPrompt || interval !== String(blocker.firstInterval) || maxInterval !== String(blocker.maxInterval);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  //The history: again whenever a check started or ended
  useEffect(() => {
    let stopped = false;
    api.listBlockerChecks(ids).then(list => !stopped && setChecks(list), (e: Error) => !stopped && setError(e.message));
    return () => {
      stopped = true;
    };
  }, [blocker.id, blocker.checks, blocker.checking]);

  useEffect(() => {
    setCheckItems(null);
    if (!openCheck)
      return;
    let stopped = false;
    api.getBlockerCheck({ ...ids, checkId: openCheck }).then(items => !stopped && setCheckItems(items), (e: Error) => !stopped && setError(e.message));
    return () => {
      stopped = true;
    };
  }, [openCheck, blocker.checks]);

  async function save() {
    setError("");
    try {
      await api.updateBlocker({
        ...ids, summary, ...blocker.kind === "check" ? { checkPrompt } : {},
        intervalMinutes: Number(interval), maxIntervalMinutes: Number(maxInterval)
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const readOnly = Boolean(conversation.archived);
  const t = blocker.tokens;
  return (
    <dialog ref={dialog} className="dialog blocker-dialog" onCancel={onClose} aria-label="Blocker">
      <div className="blocker-dialog__body">
        <div className="settings__header">
          <h2>Blocker: {blocker.summary}</h2>
          <button type="button" className="settings__close" aria-label="Close" title="Close" onClick={onClose}>✕</button>
        </div>
        <dl className="blocker-dialog__facts">
          <dt>State</dt><dd>{blocker.handled ? `${stateLabels[blocker.state]}, handled ${formatDate(blocker.handled)}` : stateLabels[blocker.state]}{blocker.checking && " (checking now)"}</dd>
          <dt>Kind</dt><dd>{blocker.kind === "time" ? "Waits for a time" : "Checked by a model that may only read"}</dd>
          <dt>Created</dt><dd>{formatDate(blocker.created)}</dd>
          {blocker.state === "active" && <><dt>{blocker.kind === "time" ? "Resolved at" : "Next check"}</dt><dd>{formatDate(blocker.nextCheck)}{blocker.kind === "check" && `, then after ${blocker.interval} minutes`}</dd></>}
          {blocker.ended && <><dt>{blocker.state === "resolved" ? "Resolved" : "Stopped"}</dt><dd>{formatDate(blocker.ended)}</dd></>}
          <dt>Checks</dt><dd>{blocker.checks} in total, {blocker.checksSinceStart} since it was accepted or resumed</dd>
          <dt>Tokens</dt><dd>{formatNumber(t.input)} input, {formatNumber(t.output)} output, {formatNumber(t.cacheRead)} cache read, {formatNumber(t.cacheCreation)} cache write</dd>
          <dt>Cost</dt><dd>{formatCost(blocker.costUsd)} (what the API would charge; on a subscription it counts toward your plan's usage)</dd>
          {blocker.lastCheck && <><dt>Last check</dt><dd>{formatDate(blocker.lastCheck)}: {describeOutcome(blocker.lastOutcome)}{blocker.lastFinding && `. ${blocker.lastFinding}`}</dd></>}
        </dl>

        <form className="blocker-dialog__form" onSubmit={e => {
          e.preventDefault();
          void save();
        }}>
          <Field label="Summary">
            <input type="text" value={summary} onChange={e => setSummary(e.target.value)} readOnly={readOnly} maxLength={60} />
          </Field>
          {blocker.kind === "check" && <Field label="Instructions for the check (it doesn't see the conversation)">
            <textarea rows={6} value={checkPrompt} onChange={e => setCheckPrompt(e.target.value)} readOnly={readOnly} />
          </Field>}
          {blocker.kind === "check" && <div className="blocker-dialog__intervals">
            <Field label="Interval (minutes)">
              <input type="number" min={5} value={interval} onChange={e => setInterval(e.target.value)} readOnly={readOnly} />
            </Field>
            <Field label="Doubling up to (minutes)">
              <input type="number" min={5} value={maxInterval} onChange={e => setMaxInterval(e.target.value)} readOnly={readOnly} />
            </Field>
          </div>}
          {!readOnly && <div className="buttons buttons--right">
            {blocker.state === "active" && blocker.kind === "check" && <button type="button" disabled={blocker.checking} onClick={() => void run(() => api.checkBlockerNow(ids))}>Check now</button>}
            <button type="submit" className="primary" disabled={!changed}>Save</button>
          </div>}
        </form>
        {error && <div className="error">{error}</div>}

        {blocker.kind === "check" && <>
          <h3>History</h3>
          {checks === null ? <div className="hint">Loading…</div>
            : !checks.length ? <div className="hint">No checks yet.</div>
            : <table className="blocker-dialog__checks">
              <thead><tr><th>Started</th><th>Outcome</th><th>Found</th><th>Tokens</th><th>Cost</th><th>Took</th></tr></thead>
              <tbody>
                {checks.map(check => (
                  <tr key={check.id} className={check.id === openCheck ? "selected" : undefined} onClick={() => setOpenCheck(check.id === openCheck ? "" : check.id)} title="Show what this check did">
                    <td>{check.started ? formatDate(check.started) : check.id}{check.manual && " (now)"}</td>
                    <td>{check.outcome === "running" ? "running" : describeOutcome(check.outcome)}</td>
                    <td>{check.finding}</td>
                    <td>{formatNumber(totalTokens(check.tokens))}</td>
                    <td>{formatCost(check.costUsd)}</td>
                    <td>{formatDuration(check.durationMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>}
          {checks && checks.length > 0 && <div className="hint">The history keeps the newest checks, as many as the maximum number of checks in the settings. The totals above count all checks.</div>}
          {openCheck && <div className="blocker-dialog__check chat__content" onClick={e => {
            if ((e.target as HTMLElement).closest("a.file-link"))
              e.preventDefault(); //no viewer here
          }}>
            {checkItems === null ? <div className="hint">Loading…</div>
              : checkItems.filter(item => showThinking || item.role !== "thinking").map(item => <div key={item.key} className={`chat__item chat__item--${item.role}`} dangerouslySetInnerHTML={{ __html: item.html }} />)}
          </div>}
        </>}
      </div>
    </dialog>
  );
}
