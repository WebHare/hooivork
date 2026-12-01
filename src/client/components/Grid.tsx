/* The lists of the UI (tasks, conversations, todo items), on React Aria's Table. It adds what all our lists share:
   - one selected row, which follows the keyboard and the mouse
   - columns you can resize, remembered in this browser per list
   - one column (the first with an "fr" width, otherwise the first) stretches so the list fills its width; the width
     you give it is its minimum
   - fixed column widths, so they don't move when the content changes
   - sorting by clicking a column header, remembered per list
   - the selection is dimmed while the list doesn't have the focus (in app.css)
   - a context menu: right click, the context menu key or Shift+F10
   - double click or Enter opens the row; in a list with a cell you can edit, Enter, F2 or a click edits it
   - optionally, dragging rows (`drag`) and dropping them on the rows of another list (`drop`) */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Cell, Column, ColumnResizer, ResizableTableContainer, Row, Table, TableBody, TableHeader, useDragAndDrop, type ColumnProps, type Key, type SortDescriptor } from "react-aria-components";
import { readStoredJSON, storeJSON } from "../storedstate.ts";
import { ContextMenu, type MenuItem, type MenuPosition } from "./ContextMenu.tsx";

type ColumnSize = NonNullable<ColumnProps["width"]>;

export interface GridColumn<R> {
  key: string;
  name: string;
  /** The width until you resize it: pixels, or eg. "1fr" to take the space left. The list's stretching column (see
      above) always takes the space left, with this as its minimum when it's in pixels */
  width: number | `${number}fr`;
  minWidth?: number;
  /** "end": right-align the column's values and header, eg. for numbers and times */
  align?: "end";
  render: (row: R) => ReactNode;
  cellClass?: (row: R) => string | undefined;
  /** The tooltip of a cell */
  title?: (row: R) => string | undefined;
  /** Makes clicking the column's header sort the list on this value */
  sortValue?: (row: R) => string | number;
  /** Edit the cell's text in place. `save` gets the new text when you're done (Enter, Tab or clicking elsewhere).
      Enter or F2 start editing, or a single click with `onClick` */
  edit?: { value: (row: R) => string; save: (row: R, value: string) => void; onClick?: boolean };
}

export interface GridSort {
  column: string;
  direction: "ascending" | "descending";
}

interface StoredLayout {
  /** The widths of the columns, as you resized them */
  widths?: Record<string, number | string>;
  /** How you sorted the list. null: in the list's own order */
  sort?: GridSort | null;
}

interface GridProps<R> {
  /** Names the list for remembering its layout */
  id: string;
  columns: GridColumn<R>[];
  /** The rows in the list's own order, used when it isn't sorted on a column */
  rows: R[];
  rowKey: (row: R) => string;
  /** How the list is sorted until you click a column header */
  defaultSort?: GridSort;
  /** The key of the selected row ("" for none) */
  selected: string;
  onSelect: (key: string) => void;
  /** Double click, or Enter in a list without cells to edit */
  onOpen?: (row: R) => void;
  /** The context menu of a row. Its actions should use the row they get, not the selection. `edit` starts editing
      one of the row's cells */
  menu?: (row: R, actions: { edit: (columnKey: string) => void }) => MenuItem[];
  /** Keys for the selected row (eg. Space to tick it). Call event.preventDefault() for keys you handle */
  onKeyDown?: (row: R, event: KeyboardEvent) => void;
  /** Shown when there are no rows */
  empty?: ReactNode;
  rowClass?: (row: R) => string | undefined;
  /** Rows can be dragged out of the list. `items` gives what a row carries, by drag type: a row that gives no type a
      drop target accepts can still be dragged, but not dropped there */
  drag?: { items: (row: R) => Record<string, string> };
  /** Something of drag type `type` can be dropped on a row (not between rows), unless `canDrop` refuses the row.
      `onDrop` gets the row and what was dropped (the text of that type) */
  drop?: { type: string; canDrop?: (row: R) => boolean; onDrop: (row: R, data: string) => void };
}

function readLayout(id: string): StoredLayout {
  const stored = readStoredJSON(`grid.${id}`);
  return stored && typeof stored === "object" ? stored as StoredLayout : {};
}

function isColumnSize(value: unknown): value is ColumnSize {
  return (typeof value === "number" && value > 0) || (typeof value === "string" && /^\d+(\.\d+)?(fr|%)$/.test(value));
}

/** The width and minimum width of a column. The stretching column takes the space left, at least the width you gave
    it (`stored`) or its default width */
function getColumnSize(column: { width: ColumnSize; minWidth?: number }, stored: ColumnSize | undefined, stretch: boolean): { width: ColumnSize; minWidth: number } {
  const minWidth = column.minWidth ?? 40;
  if (!stretch)
    return { width: stored ?? column.width, minWidth };
  const given = typeof stored === "number" ? stored : typeof column.width === "number" ? column.width : 0;
  return { width: "1fr", minWidth: Math.max(minWidth, given) };
}

function compare(a: string | number, b: string | number) {
  return typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

export function Grid<R>({ id, columns, rows, rowKey, defaultSort, selected, onSelect, onOpen, menu, onKeyDown, empty, rowClass, drag, drop }: GridProps<R>) {
  const container = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState(() => readLayout(id));
  const [widths, setWidths] = useState<Map<Key, ColumnSize>>(() =>
    new Map(Object.entries(layout.widths ?? {}).filter(([, width]) => isColumnSize(width)) as Array<[string, ColumnSize]>));
  const [contextMenu, setContextMenu] = useState<{ items: MenuItem[]; position: MenuPosition } | null>(null);
  /** The cell being edited */
  const [editing, setEditing] = useState<{ row: string; column: string } | null>(null);
  /** The column whose edge you're dragging (or resizing with the keyboard) */
  const resizingColumn = useRef<string | null>(null);
  const stretchKey = (columns.find(c => typeof c.width === "string") ?? columns[0])?.key;

  const updateLayout = useCallback((update: StoredLayout) => {
    setLayout(current => {
      const newLayout = { ...current, ...update };
      storeJSON(`grid.${id}`, newLayout);
      return newLayout;
    });
  }, [id]);

  const sort = layout.sort === undefined ? defaultSort : layout.sort ?? undefined;
  const sortColumn = columns.find(c => c.key === sort?.column && c.sortValue);

  const sortedRows = useMemo(() => {
    if (!sort || !sortColumn?.sortValue)
      return rows;
    const value = sortColumn.sortValue, sign = sort.direction === "descending" ? -1 : 1;
    return rows.toSorted((a, b) => sign * compare(value(a), value(b)));
  }, [rows, sort, sortColumn]);

  /** Clicking a header sorts on it ascending, then descending, then goes back to the list's own order */
  function changeSort(descriptor: SortDescriptor) {
    const column = String(descriptor.column);
    if (sort?.column !== column)
      updateLayout({ sort: { column, direction: "ascending" } });
    else if (sort.direction === "ascending")
      updateLayout({ sort: { column, direction: "descending" } });
    else
      updateLayout({ sort: null });
  }

  /** React Aria reports the widths of all columns while you resize one, the stretching column in pixels. Keep its
      minimum unless you're resizing that column itself, so resizing another one doesn't fix it at its current width */
  function keepStretchWidth(newWidths: Map<Key, ColumnSize>) {
    const result = new Map(newWidths);
    if (stretchKey && resizingColumn.current !== stretchKey) {
      const current = widths.get(stretchKey);
      if (current === undefined)
        result.delete(stretchKey);
      else
        result.set(stretchKey, current);
    }
    return result;
  }

  function saveWidths(reported: Map<Key, ColumnSize>) {
    const newWidths = keepStretchWidth(reported);
    resizingColumn.current = null;
    setWidths(newWidths);
    updateLayout({ widths: Object.fromEntries([...newWidths].filter(([, width]) => isColumnSize(width)).map(([key, width]) => [String(key), width])) });
  }

  const selectedRow = sortedRows.find(row => rowKey(row) === selected);

  //Keep the selected row in view when it changes from outside (a new task is selected) or the list is sorted again
  const selectedIdx = selectedRow ? sortedRows.indexOf(selectedRow) : -1;
  useEffect(() => {
    if (selectedIdx >= 0)
      container.current?.querySelector("tbody [aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [selectedIdx]);

  const closeMenu = useCallback(() => setContextMenu(null), []);

  function openMenu(row: R, position: MenuPosition) {
    //After the menu has closed: it gives the focus back to the list, which would end the editing right away
    const edit = (columnKey: string) => setTimeout(() => setEditing({ row: rowKey(row), column: columnKey }));
    const items = menu?.(row, { edit });
    if (items?.length)
      setContextMenu({ items, position });
  }

  //Give the focus back to the selected row after editing, once the editor is gone
  const refocus = useRef(false);
  useEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      container.current?.querySelector<HTMLElement>("tbody [aria-selected=true]")?.focus();
    }
  }, [editing]);

  const editColumn = columns.find(c => c.edit);

  const findRow = (key: Key) => sortedRows.find(r => rowKey(r) === String(key));
  const { dragAndDropHooks } = useDragAndDrop<{ id: string; row: R }>({
    ...drag ? { getItems: (_keys, items) => items.map(item => drag.items(item.row)) } : {},
    ...drop ? {
      acceptedDragTypes: [drop.type],
      getDropOperation: target => {
        if (target.type !== "item" || target.dropPosition !== "on")
          return "cancel";
        const row = findRow(target.key);
        return row && (drop.canDrop?.(row) ?? true) ? "move" : "cancel";
      },
      onItemDrop: async event => {
        const row = findRow(event.target.key);
        const item = event.items.find(i => i.kind === "text" && i.types.has(drop.type));
        if (row && item?.kind === "text")
          drop.onDrop(row, await item.getText(drop.type));
      }
    } : {}
  });

  /* Keys for the selected row. React Aria's rows don't take key handlers, so we catch them on the way to the row,
     before the table handles them */
  function onKeyDownCapture(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (editing || !selectedRow || !target.closest("tbody") || target.closest("input, textarea, select, button"))
      return;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    onKeyDown?.(selectedRow, event);
    if (event.defaultPrevented) {
      event.stopPropagation();
      return;
    }
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      handled();
      const rect = (target.closest("tr") ?? target).getBoundingClientRect();
      openMenu(selectedRow, { x: rect.left + 10, y: rect.bottom });
    } else if ((event.key === "Enter" || event.key === "F2") && editColumn) {
      handled();
      setEditing({ row: selected, column: editColumn.key });
    }
  }

  return (
    <div className="grid" onKeyDownCapture={onKeyDownCapture}>
      <ResizableTableContainer ref={container} className="grid__scroll" onResize={reported => setWidths(keepStretchWidth(reported))} onResizeEnd={saveWidths}>
        <Table aria-label={id} selectionMode="single" selectionBehavior="replace" disallowEmptySelection
          dragAndDropHooks={drag || drop ? dragAndDropHooks : undefined}
          selectedKeys={selectedRow ? [selected] : []}
          onSelectionChange={keys => {
            const key = keys === "all" ? undefined : [...keys][0];
            if (key !== undefined && String(key) !== selected)
              onSelect(String(key));
          }}
          sortDescriptor={sort && sortColumn ? { column: sort.column, direction: sort.direction } : undefined}
          onSortChange={changeSort}
          onRowAction={key => {
            const row = sortedRows.find(r => rowKey(r) === String(key));
            if (row && !editColumn)
              onOpen?.(row);
          }}>
          <TableHeader>
            {columns.map((c, idx) => (
              <Column key={c.key} id={c.key} isRowHeader={idx === 0} allowsSorting={Boolean(c.sortValue)} textValue={c.name}
                {...getColumnSize(c, widths.get(c.key), c.key === stretchKey)}>
                {({ sortDirection }) => (
                  <div className={c.align === "end" ? "grid__header grid__header--end" : "grid__header"}
                    onPointerDownCapture={event => {
                      if ((event.target as HTMLElement).closest(".grid__resizer"))
                        resizingColumn.current = c.key;
                    }}
                    onKeyDownCapture={event => {
                      if ((event.target as HTMLElement).closest(".grid__resizer"))
                        resizingColumn.current = c.key;
                    }}>
                    <span className="grid__headertitle">{c.name}</span>
                    {sortDirection && <span className="grid__sort" aria-hidden>{sortDirection === "ascending" ? "▲" : "▼"}</span>}
                    <ColumnResizer className="grid__resizer" />
                  </div>
                )}
              </Column>
            ))}
          </TableHeader>
          <TableBody items={sortedRows.map(row => ({ id: rowKey(row), row }))} dependencies={[columns, editing, rowClass]}
            renderEmptyState={() => empty && <div className="grid__empty">{empty}</div>}>
            {({ id: key, row }) => (
              <Row id={key} className={["grid__row", rowClass?.(row) ?? ""].join(" ").trim()} columns={columns}
                onContextMenu={event => {
                  if (!menu)
                    return;
                  event.preventDefault();
                  onSelect(key);
                  openMenu(row, { x: event.clientX, y: event.clientY });
                }}>
                {c => (
                  <Cell className={["grid__cell", c.align === "end" ? "grid__cell--end" : "", c.cellClass?.(row) ?? ""].join(" ").trim()} textValue={c.edit?.value(row)}>
                    {editing?.row === key && editing.column === c.key && c.edit
                      ? <TextEditor value={c.edit.value(row)} onDone={(value, giveFocusBack) => {
                        refocus.current = giveFocusBack;
                        setEditing(null);
                        if (value !== null && value !== c.edit!.value(row))
                          c.edit!.save(row, value);
                      }} />
                      : <div className="grid__content" title={c.title?.(row)}
                        onClick={event => {
                          if (c.edit?.onClick && event.button === 0 && !event.shiftKey && !event.metaKey && !event.ctrlKey)
                            setEditing({ row: key, column: c.key });
                        }}>
                        {c.render(row)}
                      </div>}
                  </Cell>
                )}
              </Row>
            )}
          </TableBody>
        </Table>
      </ResizableTableContainer>
      {contextMenu && <ContextMenu items={contextMenu.items} position={contextMenu.position} onClose={closeMenu} />}
    </div>
  );
}

/** Edits a cell's text. Calls onDone with the new text (Enter, Tab, or clicking elsewhere), or null when you cancel
    (Escape). `refocus`: give the focus back to the list. It keeps its keys and clicks from the list, which would
    otherwise use them to move around or select */
function TextEditor({ value, onDone }: { value: string; onDone: (value: string | null, refocus: boolean) => void }) {
  const [text, setText] = useState(value);
  const done = useRef(false);
  function finish(result: string | null, refocus: boolean) {
    if (!done.current) {
      done.current = true;
      onDone(result, refocus);
    }
  }
  return (
    <input className="grid__editor" autoFocus value={text} onChange={e => setText(e.target.value)} onFocus={e => e.target.select()}
      onBlur={() => finish(text, false)}
      onPointerDown={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Enter" || e.key === "Escape" || e.key === "Tab") {
          e.preventDefault();
          finish(e.key === "Escape" ? null : text, true);
        }
      }} />
  );
}
