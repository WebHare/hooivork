/* The selected workspace's todo list (see doc/ui.md): tick an item to complete it, click its title to edit it, type
   below the list to add one. Completed items are hidden unless "Show completed" is ticked, except those completed
   since you last looked at the list (see useLastSeen): they stay, struck through, until you leave the workspace */

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { api, type TodoRow } from "../api.ts";
import { useAutoGrow } from "../autogrow.ts";
import { askConfirm } from "../confirm.ts";
import { reuseRows } from "../reuserows.ts";
import { readStoredJSON, storeJSON, useStoredState } from "../storedstate.ts";
import { Grid, type GridColumn } from "./Grid.tsx";
import { TodoDialog } from "./TodoDialog.tsx";

/** Per workspace: until when you looked at its todo list, the last time you left the workspace (ISO date) */
function readLastSeen(): Record<string, string> {
  const stored = readStoredJSON("todos.lastSeen");
  return stored && typeof stored === "object" ? stored as Record<string, string> : {};
}

function storeLastSeen(workspaceId: string, iso: string) {
  storeJSON("todos.lastSeen", { ...readLastSeen(), [workspaceId]: iso });
}

/** Until when you looked at the workspace's todo list before you selected the workspace this time. Items completed
    after that are still shown. Looking means: the workspace was selected while the window had the focus. Leaving it
    (selecting another workspace, closing or reloading the page) stores until when you looked: just now if the
    window has the focus, else when it lost it. A workspace seen for the first time counts as seen just now */
function useLastSeen(workspaceId: string): string {
  const [lastSeen, setLastSeen] = useState({ workspaceId: "", iso: "" });
  useEffect(() => {
    if (!workspaceId)
      return;
    //Read once per selection: StrictMode runs this again right after a leave() that stored just now
    setLastSeen(current => {
      if (current.workspaceId === workspaceId)
        return current;
      let stored = readLastSeen()[workspaceId];
      if (!stored)
        storeLastSeen(workspaceId, stored = new Date().toISOString());
      return { workspaceId, iso: stored };
    });

    const looking = () => document.visibilityState === "visible" && document.hasFocus();
    /** When you last stopped looking while it was selected, "" if you didn't look at it */
    let seenUntil = "";
    const stopLooking = () => {
      seenUntil = new Date().toISOString();
    };
    const onVisibility = () => document.visibilityState === "hidden" && stopLooking();
    const leave = () => {
      const until = looking() ? new Date().toISOString() : seenUntil;
      if (until && until > (readLastSeen()[workspaceId] ?? ""))
        storeLastSeen(workspaceId, until);
    };
    window.addEventListener("blur", stopLooking);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", leave);
    return () => {
      leave();
      window.removeEventListener("blur", stopLooking);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", leave);
    };
  }, [workspaceId]);
  //Until it's read for a newly selected workspace: nothing completed counts as new
  return lastSeen.workspaceId === workspaceId ? lastSeen.iso : "9999";
}

function TodoPaneImpl({ workspaceId, refresh, run }: {
  workspaceId: string;
  /** Changes when the lists should be fetched again */
  refresh: number;
  /** Runs something that talks to the backend, showing its error */
  run: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const [todos, setTodos] = useState<TodoRow[]>([]);
  const [selected, setSelected] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const newTitleRef = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(newTitleRef, newTitle);
  const [showCompleted, setShowCompleted] = useStoredState("todos.showCompleted", "");
  /** The item whose properties dialog is open */
  const [properties, setProperties] = useState<TodoRow | null>(null);

  useEffect(() => {
    let stopped = false;
    if (!workspaceId) {
      setTodos([]);
      return;
    }
    void run(async () => {
      try {
        const list = await api.listTodos({ workspaceId });
        if (!stopped)
          setTodos(current => reuseRows(current, list));
      } catch (e) {
        if (stopped)
          return;
        setTodos([]);
        if (!(e as Error).message.startsWith("No such workspace")) //it was deleted
          throw e;
      }
    });
    return () => {
      stopped = true;
    };
  }, [workspaceId, refresh, run]);

  const lastSeen = useLastSeen(workspaceId);
  /** Completed items show with "Show completed", and those completed since you last looked always */
  const rows = useMemo(() => showCompleted ? todos : todos.filter(t => !t.done || t.done > lastSeen), [todos, showCompleted, lastSeen]);

  /** Change an item here right away, and then in the backend (which makes the list be fetched again) */
  function update(todo: TodoRow, change: { title?: string; done?: boolean }) {
    setTodos(list => list.map(t => t.id !== todo.id ? t : {
      ...t,
      ...change.title !== undefined && { title: change.title.trim() },
      ...change.done !== undefined && (change.done
        ? { done: t.done || new Date().toISOString(), doneBy: t.done ? t.doneBy : { by: "you" as const } }
        : { done: "", doneBy: null })
    }));
    void run(() => api.updateTodo({ workspaceId, todoId: todo.id, ...change }));
  }

  const add = () => run(async () => {
    if (!newTitle.trim())
      return;
    const todoId = await api.addTodo({ workspaceId, title: newTitle });
    setNewTitle("");
    setTodos(list => [...list, { id: todoId, title: newTitle.trim(), created: new Date().toISOString(), done: "", createdBy: { by: "you" }, doneBy: null }]);
  });

  const deleteTodo = (todo: TodoRow) => run(async () => {
    if (await askConfirm(`Delete '${todo.title}' from the todo list?`, "Delete"))
      await api.deleteTodo({ workspaceId, todoId: todo.id });
  });

  const columns: GridColumn<TodoRow>[] = [
    {
      key: "done", name: "✓", width: 36, minWidth: 36, sortValue: t => t.done ? 1 : 0,
      render: t => <input type="checkbox" className="todo__check" tabIndex={-1} checked={Boolean(t.done)} aria-label="Done"
        title={t.done ? `Completed ${new Date(t.done).toLocaleString()}` : "Mark as done"}
        onChange={e => update(t, { done: e.target.checked })} />
    },
    {
      key: "title", name: "Todo", width: "1fr", minWidth: 100, sortValue: t => t.title,
      render: t => t.doneBy?.by !== "claude" ? t.title : <>
        <span className="todo__title">{t.title}</span>
        {t.doneBy?.by === "claude" && <span className="todo__by-claude"
          title={`Completed by Claude${t.doneBy.name ? ` in '${t.doneBy.name}'` : ""}, ${new Date(t.done).toLocaleString()}`}>✓ Claude</span>}
      </>,
      cellClass: t => t.done ? "todo--done" : undefined,
      edit: { value: t => t.title, save: (t, title) => title.trim() && update(t, { title }), onClick: true }
    }
  ];

  return (
    <div className="pane">
      <div className="list">
        <Grid id="todos" columns={columns} rows={rows} rowKey={t => t.id} selected={selected} onSelect={setSelected}
          empty={!workspaceId ? "Select a workspace" : todos.length ? "Everything is done" : "Nothing to do yet. Add an item below."}
          onKeyDown={(t, event) => {
            if (event.key === " ") { //Space ticks the item
              event.preventDefault();
              update(t, { done: !t.done });
            }
          }}
          menu={(t, { edit }) => [
            { label: "Edit", action: () => edit("title") },
            { label: t.done ? "Mark as not done" : "Mark as done", action: () => update(t, { done: !t.done }) },
            "separator",
            { label: "Delete…", action: () => void deleteTodo(t) },
            "separator",
            { label: "Properties…", action: () => setProperties(t) }
          ]} />
      </div>
      <form className="pane__bar pane__bar--bottom todo__add" onSubmit={e => {
        e.preventDefault();
        void add();
      }}>
        <textarea ref={newTitleRef} rows={1} value={newTitle} disabled={!workspaceId} placeholder="Add a todo item… (Enter)"
          onChange={e => setNewTitle(e.target.value.replace(/\s*\n\s*/g, " "))} //a todo item is one line, which wraps
          onKeyDown={e => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void add();
            }
          }} />
        <label className="checkbox">
          <input type="checkbox" checked={Boolean(showCompleted)} onChange={e => setShowCompleted(e.target.checked ? "1" : "")} />
          Show completed{todos.some(t => t.done) && ` (${todos.filter(t => t.done).length})`}
        </label>
      </form>
      {properties && <TodoDialog workspaceId={workspaceId} todo={properties} onClose={() => setProperties(null)} />}
    </div>
  );
}

/** Memoized: it only renders again when its props change */
export const TodoPane = memo(TodoPaneImpl);
