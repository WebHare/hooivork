/* The lists of the UI (workspaces, conversations, changed files), on React Aria's Table. It adds what all our lists share:
   - one selected row, which follows the keyboard and the mouse
   - columns you can resize, remembered in this browser per list
   - one column (the first with an "fr" width, otherwise the first) stretches so the list fills its width; the width
     you give it is its minimum. Resizing it moves the border with the column after it
   - fixed column widths, so they don't move when the content changes
   - sorting by clicking a column header, remembered per list
   - the selection is dimmed while the list doesn't have the focus (in app.css)
   - a context menu: right click, the context menu key or Shift+F10
   - double click or Enter opens the row; in a list with a cell you can edit, Enter, F2 or a click edits it
   - with touch, a tap selects the row and a double tap opens it, like the mouse
   - optionally, dragging rows (`drag`) and dropping them on the rows of another list (`drop`)
   - optionally, dragging rows to another place in the list (`reorder`), while it isn't sorted on a column
   - optionally, only the rows in view are drawn (`virtualized`), for a list that can have hundreds. React Aria then draws
     <div>s instead of a <table>, so find rows and headers by their class (grid__row, grid__column) */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type SyntheticEvent } from "react";
import { Cell, Column, ColumnResizer, ResizableTableContainer, Row, Table, TableBody, TableHeader, TableLayout, useDragAndDrop, Virtualizer, type ColumnProps, type Key, type SortDescriptor } from "react-aria-components";
import { useStableCallback } from "../stablecallback.ts";
import { readStoredJSON, storeJSON } from "../storedstate.ts";
import { ContextMenu, type MenuItem, type MenuPosition } from "./ContextMenu.tsx";

type ColumnSize = NonNullable<ColumnProps["width"]>;

/** How soon a second tap on the same row must follow the first to open it */
const doubleTapMs = 400;

/** The heights in a `virtualized` list, in pixels: the same as in app.css (.grid__row, .grid__column) */
const virtualSizes = { rowHeight: 26, headingHeight: 28 };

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

interface GridProps<R extends object> {
  /** Only draw the rows in view. Its rows must have the default height. Must not change during the life of the grid */
  virtualized?: boolean;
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
  /** A click or tap on a row, also the selected one (onSelect is only called for another row). With it, a double tap
      doesn't open the row: the first tap has done its work already */
  onRowPress?: (row: R) => void;
  /** The context menu of a row. Its actions should use the row they get, not the selection. `edit` starts editing
      one of the row's cells */
  menu?: (row: R, actions: { edit: (columnKey: string) => void }) => MenuItem[];
  /** The context menu of the white space of the list, below the rows (not in the header). No menu if absent or empty */
  emptyMenu?: () => MenuItem[];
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
  /** Rows can be dragged between other rows of the list, while it is in its own order (not sorted on a column) and
      not `disabled`. `onReorder` gets the keys of all rows in their new order. Whether this is set must not change
      during the life of the grid (it changes which hooks React Aria calls): use `disabled` to turn it off */
  reorder?: { onReorder: (keys: string[]) => void; disabled?: boolean };
}

function readLayout(id: string): StoredLayout {
  const stored = readStoredJSON(`grid.${id}`);
  return stored && typeof stored === "object" ? stored as StoredLayout : {};
}

function isColumnSize(value: unknown): value is ColumnSize {
  return (typeof value === "number" && value > 0) || (typeof value === "string" && /^\d+(\.\d+)?(fr|%)$/.test(value));
}

/** The width and minimum width of a column. The stretching column takes the space left, at least the width you gave
    it (`stored`) or its default width. While you resize it, it has the width you're dragging it to (`resizingTo`),
    starting at the width it had, so it doesn't jump to the space left when you press its edge */
function getColumnSize(column: { width: ColumnSize; minWidth?: number }, stored: ColumnSize | undefined, stretch: boolean, resizingTo?: number): { width: ColumnSize; minWidth: number } {
  const minWidth = column.minWidth ?? 40;
  if (!stretch)
    return { width: stored ?? column.width, minWidth };
  if (resizingTo !== undefined)
    return { width: resizingTo, minWidth };
  const given = typeof stored === "number" ? stored : typeof column.width === "number" ? column.width : 0;
  return { width: "1fr", minWidth: Math.max(minWidth, given) };
}

function compare(a: string | number, b: string | number) {
  return typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

function GridImpl<R extends object>({ virtualized, id, columns, rows, rowKey, defaultSort, selected, onSelect, onOpen, onRowPress, menu, emptyMenu, onKeyDown, empty, rowClass, drag, drop, reorder }: GridProps<R>) {
  const container = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState(() => readLayout(id));
  const [widths, setWidths] = useState<Map<Key, ColumnSize>>(() =>
    new Map(Object.entries(layout.widths ?? {}).filter(([, width]) => isColumnSize(width)) as Array<[string, ColumnSize]>));
  const [contextMenu, setContextMenu] = useState<{ items: MenuItem[]; position: MenuPosition } | null>(null);
  /** The cell being edited */
  const [editing, setEditing] = useState<{ row: string; column: string } | null>(null);
  /** The column whose edge you're dragging (or resizing with the keyboard). For the stretching column also its
      width and the one of the column after it when you started, how far the list was wider than its container, and
      the width you're dragging it to.
      State, so the stretching column is fixed at its width (getColumnSize) before React Aria starts resizing it */
  const [resizing, setResizing] = useState<{ key: string; stretchStart?: number; nextStart?: number; overflow?: number; stretchNow?: number } | null>(null);
  const stretchIdx = Math.max(0, columns.findIndex(c => typeof c.width === "string"));
  const stretchKey = columns[stretchIdx]?.key;
  const nextColumn = columns[stretchIdx + 1];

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

  /** Starts resizing a column (pointer down on, or focus of, the edge of its header) */
  function startResizing(key: string) {
    if (resizing?.key === key)
      return;
    if (key !== stretchKey) {
      setResizing({ key });
      return;
    }
    const headers = [...container.current?.querySelectorAll<HTMLElement>(".grid__column") ?? []];
    const total = headers.reduce((sum, th) => sum + th.offsetWidth, 0);
    setResizing({
      key, stretchStart: headers[stretchIdx]?.offsetWidth, nextStart: headers[stretchIdx + 1]?.offsetWidth,
      overflow: Math.max(0, total - (container.current?.clientWidth ?? total))
    });
  }

  /** React Aria reports the widths of all columns while you resize one, the stretching column in pixels. Keep its
      minimum unless you're resizing that column itself, so resizing another one doesn't fix it at its current width.
      Resizing the stretching column moves the border with the column after it: that column gives the space the
      stretching column takes (down to its minimum), and gets the space it gives up once the list no longer scrolls
      sideways. Otherwise the stretching column would just take the space back */
  function keepStretchWidth(newWidths: Map<Key, ColumnSize>) {
    const result = new Map(newWidths);
    if (!stretchKey)
      return result;
    if (resizing?.key !== stretchKey) {
      const current = widths.get(stretchKey);
      if (current === undefined)
        result.delete(stretchKey);
      else
        result.set(stretchKey, current);
      return result;
    }
    const newStretch = result.get(stretchKey);
    const { stretchStart, nextStart, overflow = 0 } = resizing;
    if (nextColumn && typeof newStretch === "number" && stretchStart !== undefined && nextStart !== undefined) {
      const given = stretchStart - newStretch;
      const nextWidth = given > 0 ? nextStart + Math.max(0, given - overflow) : nextStart + given;
      result.set(nextColumn.key, Math.max(nextColumn.minWidth ?? 40, Math.round(nextWidth)));
    }
    return result;
  }

  //A pointer up without dragging resizes nothing, so React Aria doesn't call onResizeEnd
  useEffect(() => {
    if (!resizing)
      return;
    const onPointerUp = () => setTimeout(() => setResizing(null));
    window.addEventListener("pointerup", onPointerUp);
    return () => window.removeEventListener("pointerup", onPointerUp);
  }, [resizing]);

  function saveWidths(reported: Map<Key, ColumnSize>) {
    const newWidths = keepStretchWidth(reported);
    setResizing(null);
    setWidths(newWidths);
    updateLayout({ widths: Object.fromEntries([...newWidths].filter(([, width]) => isColumnSize(width)).map(([key, width]) => [String(key), width])) });
  }

  const selectedRow = sortedRows.find(row => rowKey(row) === selected);

  //Keep the selected row in view when it changes from outside (a new workspace is selected) or the list is sorted again
  const selectedIdx = selectedRow ? sortedRows.indexOf(selectedRow) : -1;
  useEffect(() => {
    const node = container.current;
    if (selectedIdx < 0 || !node)
      return;
    if (!virtualized) {
      node.querySelector(".grid__row[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
      return;
    }
    //The row may not be drawn. The header stays in view above the rows
    const top = selectedIdx * virtualSizes.rowHeight, bottom = top + virtualSizes.rowHeight + virtualSizes.headingHeight;
    if (top < node.scrollTop)
      node.scrollTop = top;
    else if (bottom > node.scrollTop + node.clientHeight)
      node.scrollTop = bottom - node.clientHeight;
  }, [selectedIdx]);

  const closeMenu = useCallback(() => setContextMenu(null), []);

  /** React Aria draws a row again only when its item is another object, so each row keeps its item as long as the row
      itself is the same object (see reuserows.ts) */
  const itemCache = useRef(new WeakMap<object, { id: string; row: R }>());
  const items = useMemo(() => sortedRows.map(row => {
    let item = itemCache.current.get(row);
    if (!item)
      itemCache.current.set(row, item = { id: rowKey(row), row });
    return item;
  }), [sortedRows]);

  function openMenu(row: R, position: MenuPosition) {
    //After the menu has closed: it gives the focus back to the list, which would end the editing right away
    const edit = (columnKey: string) => setTimeout(() => setEditing({ row: rowKey(row), column: columnKey }));
    const items = menu?.(row, { edit });
    if (items?.length)
      setContextMenu({ items, position });
  }

  //Stable: a row that isn't drawn again keeps the callback it was drawn with
  const onRowContextMenu = useStableCallback((row: R, event: MouseEvent) => {
    if (!menu)
      return;
    event.preventDefault();
    onSelect(rowKey(row));
    openMenu(row, { x: event.clientX, y: event.clientY });
  });

  //Give the focus back to the selected row after editing, once the editor is gone
  const refocus = useRef(false);
  useEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      container.current?.querySelector<HTMLElement>(".grid__row[aria-selected=true]")?.focus();
    }
  }, [editing]);

  const editColumn = columns.find(c => c.edit);
  const findRow = (key: Key) => sortedRows.find(r => rowKey(r) === String(key));

  /* Opening a row: Enter, a double click, or with touch (or a pen) a double tap. We don't use React Aria's
     onRowAction: with touch it runs the action on a single tap and selects only on a long press, which also switches
     the list to "toggle" selection for good. Without it, a tap selects like a click and a long press can drag */
  const lastPointerType = useRef("");
  const lastTap = useRef<{ key: string; time: number } | null>(null);

  function openRow(key: string) {
    const row = findRow(key);
    if (row && !editColumn)
      onOpen?.(row);
  }

  /** The key of the row an event happened in, if it's a row of this list */
  function eventRowKey(event: SyntheticEvent): string | null {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, button"))
      return null;
    const tr = target.closest<HTMLElement>(".grid__row[data-key]");
    return tr && container.current?.contains(tr) ? tr.dataset.key ?? null : null;
  }

  //In the capture phase: React Aria stops clicks on the rows from bubbling
  function onRowClick(event: MouseEvent) {
    if (onRowPress) {
      const pressed = eventRowKey(event);
      const row = pressed === null ? undefined : findRow(pressed);
      if (row)
        onRowPress(row);
      return;
    }
    if (lastPointerType.current !== "touch" && lastPointerType.current !== "pen")
      return;
    const key = eventRowKey(event);
    if (key === null)
      return;
    const now = Date.now(), previous = lastTap.current;
    const doubleTap = previous?.key === key && now - previous.time < doubleTapMs;
    lastTap.current = doubleTap ? null : { key, time: now };
    if (doubleTap)
      openRow(key);
  }

  function onRowDoubleClick(event: MouseEvent) {
    //A double tap is handled by onRowClick (some browsers also send a dblclick for it)
    if (lastPointerType.current === "touch" || lastPointerType.current === "pen")
      return;
    const key = eventRowKey(event);
    if (key !== null)
      openRow(key);
  }

  /** Reordering: only in the list's own order. Its rows carry this type, so they can't be dropped between the rows of
      another list. Which hooks React Aria gets must not change between renders (it calls them conditionally), so
      they depend on `reorder` being set, not on `reorder.disabled` or the sorting */
  const canReorder = Boolean(reorder) && !reorder?.disabled && !sortColumn;
  const reorderType = `application/x-hooivork-row-${id}`;
  const { dragAndDropHooks } = useDragAndDrop<{ id: string; row: R }>({
    ...drag || reorder ? {
      getItems: (_keys, items) => items.map(item => ({ ...drag?.items(item.row), ...canReorder ? { [reorderType]: rowKey(item.row) } : {} }))
    } : {},
    ...drop || reorder ? {
      acceptedDragTypes: [...drop ? [drop.type] : [], ...reorder ? [reorderType] : []],
      //On a row: drop. Between rows: reorder
      getDropOperation: (target, types) => {
        if (target.type !== "item")
          return "cancel";
        if (target.dropPosition !== "on")
          return canReorder && types.has(reorderType) ? "move" : "cancel";
        const row = findRow(target.key);
        return drop && types.has(drop.type) && row && (drop.canDrop?.(row) ?? true) ? "move" : "cancel";
      }
    } : {},
    ...drop ? {
      onItemDrop: async event => {
        const row = findRow(event.target.key);
        const item = event.items.find(i => i.kind === "text" && i.types.has(drop.type));
        if (row && item?.kind === "text")
          drop.onDrop(row, await item.getText(drop.type));
      }
    } : {},
    ...reorder ? {
      onReorder: event => {
        if (!canReorder)
          return;
        const moving = sortedRows.filter(row => event.keys.has(rowKey(row)));
        const others = sortedRows.filter(row => !event.keys.has(rowKey(row)));
        const targetIdx = others.findIndex(row => rowKey(row) === String(event.target.key));
        if (!moving.length || targetIdx < 0)
          return;
        others.splice(targetIdx + (event.target.dropPosition === "after" ? 1 : 0), 0, ...moving);
        reorder.onReorder(others.map(rowKey));
      }
    } : {}
  });

  /* Keys for the selected row. React Aria's rows don't take key handlers, so we catch them on the way to the row,
     before the table handles them */
  function onKeyDownCapture(event: KeyboardEvent) {
    lastPointerType.current = "keyboard";
    const target = event.target as HTMLElement;
    if (editing || !selectedRow || !target.closest(".grid__row") || target.closest("input, textarea, select, button"))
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
      const rect = (target.closest(".grid__row") ?? target).getBoundingClientRect();
      openMenu(selectedRow, { x: rect.left + 10, y: rect.bottom });
    } else if ((event.key === "Enter" || event.key === "F2") && editColumn) {
      handled();
      setEditing({ row: selected, column: editColumn.key });
    } else if (event.key === "Enter" && onOpen && !event.repeat) {
      handled();
      onOpen(selectedRow);
    }
  }

  const table = (
    <Table aria-label={id} selectionMode="single" selectionBehavior="replace" disallowEmptySelection
      dragAndDropHooks={drag || drop || reorder ? dragAndDropHooks : undefined}
      selectedKeys={selectedRow ? [selected] : []}
      onSelectionChange={keys => {
        const key = keys === "all" ? undefined : [...keys][0];
        if (key !== undefined && String(key) !== selected)
          onSelect(String(key));
      }}
      sortDescriptor={sort && sortColumn ? { column: sort.column, direction: sort.direction } : undefined}
      onSortChange={changeSort}>
      <TableHeader>
        {columns.map((c, idx) => (
          <Column key={c.key} id={c.key} className="grid__column" isRowHeader={idx === 0} allowsSorting={Boolean(c.sortValue)} textValue={c.name}
            {...getColumnSize(c, widths.get(c.key), c.key === stretchKey, resizing?.key === c.key ? resizing.stretchNow ?? resizing.stretchStart : undefined)}>
            {({ sortDirection }) => (
              <div className={c.align === "end" ? "grid__header grid__header--end" : "grid__header"}
                onPointerDownCapture={event => {
                  if ((event.target as HTMLElement).closest(".grid__resizer"))
                    startResizing(c.key);
                }}
                onFocusCapture={event => {
                  if ((event.target as HTMLElement).closest(".grid__resizer"))
                    startResizing(c.key);
                }}
                onBlurCapture={event => {
                  if ((event.target as HTMLElement).closest(".grid__resizer"))
                    setResizing(null);
                }}>
                <span className="grid__headertitle">{c.name}</span>
                {sortDirection && <span className="grid__sort" aria-hidden>{sortDirection === "ascending" ? "▲" : "▼"}</span>}
                <ColumnResizer className="grid__resizer" />
              </div>
            )}
          </Column>
        ))}
      </TableHeader>
      <TableBody items={items} dependencies={[columns, editing, rowClass]}
        renderEmptyState={() => empty && <div className="grid__empty">{empty}</div>}>
        {({ id: key, row }) => (
          <Row id={key} className={["grid__row", rowClass?.(row) ?? ""].join(" ").trim()} columns={columns}
            onContextMenu={event => onRowContextMenu(row, event)}>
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
  );

  return (
    <div className="grid" onKeyDownCapture={onKeyDownCapture} onPointerDownCapture={event => {
      lastPointerType.current = event.pointerType;
    }} onClickCapture={onRowClick} onDoubleClickCapture={onRowDoubleClick} onContextMenu={event => {
      //A row has handled its own
      const target = event.target as HTMLElement;
      if (event.defaultPrevented || !emptyMenu || target.closest(".grid__row, .grid__column"))
        return;
      const items = emptyMenu();
      if (!items.length)
        return;
      event.preventDefault();
      setContextMenu({ items, position: { x: event.clientX, y: event.clientY } });
    }}>
      <ResizableTableContainer ref={container} className="grid__scroll" onResize={reported => {
        setWidths(keepStretchWidth(reported));
        const stretchNow = stretchKey && resizing?.key === stretchKey ? reported.get(stretchKey) : undefined;
        if (typeof stretchNow === "number")
          setResizing(current => current && { ...current, stretchNow });
      }} onResizeEnd={saveWidths}>
        {virtualized ? <Virtualizer layout={TableLayout} layoutOptions={virtualSizes}>{table}</Virtualizer> : table}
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

/** Memoized: it only renders again when its props change, so pass stable callbacks (see stablecallback.ts) */
export const Grid = memo(GridImpl) as typeof GridImpl;
