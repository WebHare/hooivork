/* The selected task's todo list (see doc/ui.md): tick an item to complete it, click its title to edit it, type
   below the list to add one. Completed items are hidden unless "Show completed" is ticked */

import { useEffect, useMemo, useRef, useState } from "react";
import { api, type TodoRow } from "../api.ts";
import { useAutoGrow } from "../autogrow.ts";
import { useStoredState } from "../storedstate.ts";
import { Grid, type GridColumn } from "./Grid.tsx";
import { TodoDialog } from "./TodoDialog.tsx";

export function TodoPane({ taskId, refresh, run }: {
  taskId: string;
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
    if (!taskId) {
      setTodos([]);
      return;
    }
    void run(async () => {
      try {
        const list = await api.listTodos({ taskId });
        if (!stopped)
          setTodos(list);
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
  }, [taskId, refresh, run]);

  const rows = useMemo(() => showCompleted ? todos : todos.filter(t => !t.done), [todos, showCompleted]);

  /** Change an item here right away, and then in the backend (which makes the list be fetched again) */
  function update(todo: TodoRow, change: { title?: string; done?: boolean }) {
    setTodos(list => list.map(t => t.id !== todo.id ? t : {
      ...t,
      ...change.title !== undefined && { title: change.title.trim() },
      ...change.done !== undefined && (change.done
        ? { done: t.done || new Date().toISOString(), doneBy: t.done ? t.doneBy : { by: "you" as const } }
        : { done: "", doneBy: null })
    }));
    //An item that disappears passes the selection on to the one taking its place
    if (change.done && !showCompleted && todo.id === selected) {
      const idx = rows.indexOf(todo);
      setSelected((rows[idx + 1] ?? rows[idx - 1])?.id ?? "");
    }
    void run(() => api.updateTodo({ taskId, todoId: todo.id, ...change }));
  }

  const add = () => run(async () => {
    if (!newTitle.trim())
      return;
    const todoId = await api.addTodo({ taskId, title: newTitle });
    setNewTitle("");
    setTodos(list => [...list, { id: todoId, title: newTitle.trim(), created: new Date().toISOString(), done: "", createdBy: { by: "you" }, doneBy: null }]);
  });

  const deleteTodo = (todo: TodoRow) => run(async () => {
    if (confirm(`Delete '${todo.title}' from the todo list?`))
      await api.deleteTodo({ taskId, todoId: todo.id });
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
      render: t => t.title, cellClass: t => t.done ? "todo--done" : undefined,
      edit: { value: t => t.title, save: (t, title) => title.trim() && update(t, { title }), onClick: true }
    }
  ];

  return (
    <div className="pane">
      <div className="list">
        <Grid id="todos" columns={columns} rows={rows} rowKey={t => t.id} selected={selected} onSelect={setSelected}
          empty={!taskId ? "Select a workspace" : todos.length ? "Everything is done" : "Nothing to do yet. Add an item below."}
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
        <textarea ref={newTitleRef} rows={1} value={newTitle} disabled={!taskId} placeholder="Add a todo item… (Enter)"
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
      {properties && <TodoDialog taskId={taskId} todo={properties} onClose={() => setProperties(null)} />}
    </div>
  );
}
