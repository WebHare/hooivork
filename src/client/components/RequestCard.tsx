/* A tool call that waits for the user, shown at the bottom of the chat: Claude's questions as a form (radio buttons
   or checkboxes per question, plus "Other" with free text), or a permission request with Allow and Deny, and
   "Always allow" when Claude Code suggested permission changes so it won't ask again. A request never takes the
   focus: you may be typing elsewhere, and a Space or Enter meant for that must not answer it. The answer
   goes to the API's answerRequest; the request disappears when the pushed live state no longer has it. */

import { useState } from "react";
import type { PendingRequest, PermissionRequest, Question, QuestionRequest } from "../../shared/protocol.ts";
import { api } from "../api.ts";
import { useStoredState } from "../storedstate.ts";

const other = "\u0000other"; //the choice key of "Other"

interface Props {
  workspaceId: string;
  convId: string;
  request: PendingRequest;
}

export function RequestCard(props: Props) {
  return props.request.kind === "question"
    ? <QuestionCard {...props} request={props.request} />
    : <PermissionCard {...props} request={props.request} />;
}

function useAnswer({ workspaceId, convId, request }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function send(answer: { allow: boolean; answers?: Record<string, string>; message?: string; always?: boolean }) {
    setBusy(true);
    setError("");
    try {
      await api.answerRequest({ workspaceId, convId, requestId: request.id, ...answer });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return { busy, error, send };
}

/** The answer to one question: the chosen labels, "Other" included as its text */
function getAnswer(question: Question, chosen: Set<string>, otherText: string) {
  return question.options.filter(option => chosen.has(option.label)).map(option => option.label)
    .concat(chosen.has(other) && otherText.trim() ? [otherText.trim()] : [])
    .join(", ");
}

function QuestionCard(props: Props & { request: QuestionRequest }) {
  const { questions } = props.request;
  const [chosen, setChosen] = useState<Array<Set<string>>>(() => questions.map(() => new Set()));
  const [otherTexts, setOtherTexts] = useState<string[]>(() => questions.map(() => ""));
  const { busy, error, send } = useAnswer(props);

  function choose(idx: number, key: string, on: boolean) {
    setChosen(prev => prev.map((set, i) => {
      if (i !== idx)
        return set;
      const next = new Set(questions[idx].multiSelect ? set : []);
      if (on)
        next.add(key);
      else
        next.delete(key);
      return next;
    }));
  }

  function setOther(idx: number, text: string) {
    setOtherTexts(prev => prev.map((t, i) => i === idx ? text : t));
    if (text)
      choose(idx, other, true);
  }

  const answers = Object.fromEntries(questions.map((q, idx) => [q.question, getAnswer(q, chosen[idx], otherTexts[idx])]));
  const complete = Object.values(answers).every(Boolean);

  return (
    <form className="request request--question" onSubmit={e => {
      e.preventDefault();
      void send({ allow: true, answers });
    }}>
      {questions.map((q, idx) => {
        const preview = q.options.find(option => chosen[idx].has(option.label) && option.preview)?.preview;
        return (
          <fieldset key={idx} className="request__question" disabled={busy}>
            <legend>
              {q.header && <span className="request__header">{q.header}</span>}
              {q.question}
            </legend>
            {q.options.map(option => (
              <label key={option.label} className="request__option">
                <input type={q.multiSelect ? "checkbox" : "radio"} name={`q${idx}`} checked={chosen[idx].has(option.label)} onChange={e => choose(idx, option.label, e.target.checked)} />
                <span>
                  <span className="request__label">{option.label}</span>
                  {option.description && <span className="request__description">{option.description}</span>}
                </span>
              </label>
            ))}
            <label className="request__option">
              <input type={q.multiSelect ? "checkbox" : "radio"} name={`q${idx}`} checked={chosen[idx].has(other)} onChange={e => choose(idx, other, e.target.checked)} />
              <input type="text" className="request__other" placeholder="Other…" value={otherTexts[idx]} onChange={e => setOther(idx, e.target.value)} />
            </label>
            {preview && <pre className="request__preview">{preview}</pre>}
          </fieldset>
        );
      })}
      {error && <div className="request__error">{error}</div>}
      <div className="request__buttons">
        <button type="button" disabled={busy} onClick={() => void send({ allow: false })}>Dismiss</button>
        <button type="submit" className="primary" disabled={busy || !complete}>Submit</button>
      </div>
    </form>
  );
}

/** What the tool would do. When that is a code block (a command, or the input as JSON), an icon in its corner turns
    wrapping its long lines on or off */
function RequestDetail({ html }: { html: string }) {
  const [wrap, setWrap] = useStoredState("requests.wordWrap", "on");
  if (!html.startsWith("<pre>")) //eg. a plan
    return <div className="request__detail" dangerouslySetInnerHTML={{ __html: html }} />;
  return (
    <div className={`request__code ${wrap === "on" ? "request__code--wrap" : ""}`}>
      <div className="request__detail" dangerouslySetInnerHTML={{ __html: html }} />
      <button type="button" className="request__wrap" title="Word wrap" aria-label="Word wrap" aria-pressed={wrap === "on"} onClick={() => setWrap(wrap === "on" ? "off" : "on")}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 3.5h12M2 8h9.5a2.25 2.25 0 0 1 0 4.5H8M9.8 10.7 8 12.5l1.8 1.8M2 12.5h3" />
        </svg>
      </button>
    </div>
  );
}

function PermissionCard(props: Props & { request: PermissionRequest }) {
  const { request } = props;
  const [reason, setReason] = useState("");
  const { busy, error, send } = useAnswer(props);
  return (
    <div className="request request--permission">
      <div className="request__title">{request.title}</div>
      {request.description && <div className="request__description">{request.description}</div>}
      {request.detailHtml && <RequestDetail html={request.detailHtml} />}
      <input type="text" className="request__reason" placeholder="Reason for denying (optional, Claude sees it)" value={reason} disabled={busy} onChange={e => setReason(e.target.value)} />
      {request.alwaysAllow.length > 0 && (
        <div className="request__always">
          "Always allow" also does this:
          <ul>{request.alwaysAllow.map((line, idx) => <li key={idx}>{line}</li>)}</ul>
        </div>
      )}
      {error && <div className="request__error">{error}</div>}
      <div className="request__buttons">
        <button disabled={busy} className={request.defaultToNo ? "primary" : ""} onClick={() => void send({ allow: false, message: reason })}>Deny</button>
        {request.alwaysAllow.length > 0 && <button disabled={busy} onClick={() => void send({ allow: true, always: true })}>Always allow</button>}
        <button disabled={busy} className={request.defaultToNo ? "" : "primary"} onClick={() => void send({ allow: true })}>Allow</button>
      </div>
    </div>
  );
}
