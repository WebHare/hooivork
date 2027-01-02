/* Claude's own task list in the selected conversation, above its message box: one line "Tasks 3/7" with the task
   Claude works on, which opens to show the list. It is Claude's progress on its own work, so there is nothing to
   click but open and close: the steps that are yours to do are in LeftForYouBar.tsx. Only there while Claude has
   tasks (see "Claude's task list" in doc/conversations.md, and server/claudetasks.ts for where the list comes from) */

import { useState } from "react";
import type { ClaudeTask } from "../api.ts";

const marks: Record<ClaudeTask["status"], string> = { completed: "✓", in_progress: "▸", pending: "○" };
const labels: Record<ClaudeTask["status"], string> = { completed: "done", in_progress: "in progress", pending: "to do" };

export function TaskBar({ tasks }: { tasks: ClaudeTask[] }) {
  const [open, setOpen] = useState(false);
  if (!tasks.length)
    return null;
  const done = tasks.filter(task => task.status === "completed").length;
  const current = tasks.find(task => task.status === "in_progress");
  const next = tasks.find(task => task.status === "pending");
  const now = current ? current.activeForm || current.subject
    : done === tasks.length ? "all done"
    : next ? `next: ${next.subject}`
    : "";
  return (
    <div className="pane__bar taskbar">
      <button type="button" className="taskbar__summary" aria-expanded={open} title="Claude's own task list for its work in this conversation. Only to read" onClick={() => setOpen(!open)}>
        <span className="taskbar__toggle" aria-hidden="true">{open ? "▾" : "▸"}</span>
        <span className="taskbar__title">Tasks {done}/{tasks.length}</span>
        {now && <span className={`taskbar__now${current ? " taskbar__now--active" : ""}`}>{now}</span>}
      </button>
      {open && <ul className="taskbar__list">
        {tasks.map(task => (
          <li key={task.id} className={`taskbar__task taskbar__task--${task.status}`}>
            <span className="taskbar__mark" role="img" aria-label={labels[task.status]}>{marks[task.status]}</span>
            <span className="taskbar__subject">{task.subject}</span>
          </li>
        ))}
      </ul>}
    </div>
  );
}
