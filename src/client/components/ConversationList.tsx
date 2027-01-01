/* The list of conversations (with the (New) rows), their context menu, and the buttons below it */

import { memo, useMemo, type KeyboardEvent, type ReactNode } from "react";
import { api } from "../api.ts";
import { conversationDragType, Age, formatDate, isNewRow, openLeftForUser, type ConversationItem, type Run } from "../conversations.ts";
import type { MenuItem } from "./ContextMenu.tsx";
import { Grid, type GridColumn } from "./Grid.tsx";
import { useStableCallback } from "../stablecallback.ts";
import { copyConversationLink } from "../links.ts";
import { downloadChatLog } from "../chatlog.ts";
import { conversationIdOfDraft } from "../../shared/links.ts";

/** How many steps are left for you in a conversation, for its status. None for an archived one: it is done with */
const leftCount = (c: ConversationItem) => c.archived ? 0 : openLeftForUser(c).length;

export interface ConversationListProps {
  rows: ConversationItem[];
  selected: string;
  onSelect: (id: string) => void;
  /** A click or tap on a row, also the selected one: on a phone that shows the conversation. The columns are then
      narrow enough to fit a phone, with widths remembered apart from the wide list's */
  onRowPress?: (row: ConversationItem) => void;
  /** Show a Workspace column: the list has the conversations of several workspaces */
  showWorkspace: boolean;
  /** Above the list, eg. a pulldown to choose the workspace */
  header?: ReactNode;
  /** Leave out the buttons below the list (their actions are in the context menu too), eg. in a narrow view */
  compact?: boolean;
  /** The line above the list, eg. the workspace's folder */
  hint: string;
  /** The archived conversations in the workspace, and whether to show them */
  archivedCount: number;
  showArchived: boolean;
  onShowArchivedChange: (show: boolean) => void;
  /** Opening (double-clicking) a (New) row */
  onOpenNewRow: (row: ConversationItem) => void;
  onDiscardNewRow: (row: ConversationItem) => void;
  onSettings: () => void;
  /** New conversation, in the white space's context menu. Absent when there is no workspace to add it to */
  onNew?: () => void;
  /** Move to workspace…, absent when there is nowhere to move to */
  onMove?: () => void;
  onArchive: (c: ConversationItem) => void;
  onUnarchive: (c: ConversationItem) => void;
  onRemove: (c: ConversationItem) => void;
  /** Dragging a conversation to another place in the list: gets the ids of the rows in their new order. Absent when the
      list can't be put in an order of your own (with all workspaces listed) */
  onReorder?: (ids: string[]) => void;
  /** Reset order, in the white space's context menu. Absent when the list isn't in an order of your own */
  onResetOrder?: () => void;
  run: Run;
}

const rowKey = (c: ConversationItem) => c.id;
const rowClass = (c: ConversationItem) => c.archived ? "conversation--archived" : undefined;
const drag = { items: (c: ConversationItem): Record<string, string> => ({ "text/plain": c.name, ...c.canMove ? { [conversationDragType]: JSON.stringify({ workspaceId: c.workspaceId, convId: c.id }) } : {} }) };

function ConversationListImpl(props: ConversationListProps) {
  const { rows, selected, showWorkspace, run } = props;
  const compact = Boolean(props.onRowPress);
  const conversation = rows.find(c => c.id === selected && !isNewRow(c));
  const dismiss = (c: ConversationItem) => void run(() => api.dismissConversation({ workspaceId: c.workspaceId, convId: c.id }));

  const columns = useMemo((): GridColumn<ConversationItem>[] => [
    { key: "name", name: "Conversation", width: compact ? 170 : 200, render: c => c.name, title: c => c.name, sortValue: c => c.name, cellClass: c => c.unread ? "unread" : undefined },
    ...showWorkspace ? [{ key: "workspace", name: "Workspace", width: compact ? 110 : 140, render: (c: ConversationItem) => c.workspaceTitle, title: (c: ConversationItem) => c.workspaceTitle, sortValue: (c: ConversationItem) => c.workspaceTitle }] : [],
    {
      key: "status", name: "Status", width: compact ? 130 : 160, sortValue: c => c.statusLabel, cellClass: c => `status status--${c.status}`,
      title: c => [c.statusDetail ? `${c.statusLabel}: ${c.statusDetail}` : c.statusLabel, ...leftCount(c) ? [`Left for you: ${openLeftForUser(c).map(item => item.text).join("; ")}`] : []].join("\n"),
      render: c => <>{c.statusLabel}{c.statusDetail && <span className="status__detail">: {c.statusDetail}</span>}{c.unread && <span className="status__unread" title="A turn ended since you last looked"> · Unread</span>}{leftCount(c) > 0 && <span className="status__left"> · {leftCount(c)} left for you</span>}</>
    },
    { key: "last", name: "Last", width: 50, align: "end", render: c => isNewRow(c) ? "" : <Age iso={c.lastMessage} />, sortValue: c => c.lastMessage, title: c => isNewRow(c) ? undefined : `Last message: ${new Date(c.lastMessage).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })}\nStarted: ${formatDate(c.started)}` }
  ], [showWorkspace, compact]);

  /* Grid is memoized: with callbacks that stay the same, it only renders when the rows or the selection change */
  const onOpen = useStableCallback((c: ConversationItem) => isNewRow(c) ? props.onOpenNewRow(c) : props.onSettings());
  const onKeyDown = useStableCallback((c: ConversationItem, event: KeyboardEvent) => {
    //D dismisses, A archives the selected conversation, like the items in its menu
    if (isNewRow(c) || event.ctrlKey || event.metaKey || event.altKey || event.repeat)
      return;
    const key = event.key.toLowerCase();
    if (key === "d" && c.canDismiss) {
      event.preventDefault();
      dismiss(c);
    } else if (key === "a" && c.canArchive) {
      event.preventDefault();
      props.onArchive(c);
    }
  });
  const onReorder = useStableCallback((ids: string[]) => props.onReorder?.(ids));
  const reorder = useMemo(() => ({ disabled: !props.onReorder, onReorder }), [!props.onReorder, onReorder]);
  const emptyMenu = useStableCallback((): MenuItem[] => [
    ...props.onNew ? [{ label: "New conversation", action: props.onNew }] : [],
    ...props.onResetOrder ? [{ label: "Reset order", action: props.onResetOrder }] : []
  ]);
  const menu = useStableCallback((c: ConversationItem): MenuItem[] => isNewRow(c) ? [
    { label: "Copy link", disabled: !conversationIdOfDraft(c.id), action: () => copyConversationLink({ workspaceId: c.workspaceId, convId: conversationIdOfDraft(c.id) }) },
    "separator",
    { label: "Discard…", action: () => props.onDiscardNewRow(c) }
  ] : [
    { label: "Stop", disabled: !c.canStop, action: () => void run(() => api.stopConversation({ workspaceId: c.workspaceId, convId: c.id })) },
    { label: "Dismiss", shortcut: "D", disabled: !c.canDismiss, action: () => dismiss(c) },
    { label: "Archive", shortcut: "A", disabled: !c.canArchive, action: () => props.onArchive(c) },
    { label: "Unarchive", disabled: !c.archived || c.workspaceArchived, action: () => props.onUnarchive(c) },
    "separator",
    { label: "Copy link", action: () => copyConversationLink({ workspaceId: c.workspaceId, convId: c.id }) },
    //Without a log yet (no turn has ended) the error bar says so
    { label: "Download log", action: () => void run(() => downloadChatLog(c.workspaceId, c.id)) },
    { label: "Settings…", action: props.onSettings },
    { label: "Move to workspace…", disabled: !c.canMove || !props.onMove, action: () => props.onMove?.() },
    { label: "Remove from workspace…", disabled: c.workspaceArchived, action: () => props.onRemove(c) }
  ]);

  return (
    <div className="pane">
      {props.header}
      <div className="pane__bar hint">{props.hint}</div>
      <div className="list">
        <Grid virtualized id={compact ? "conversations-compact" : "conversations"} columns={columns} rows={rows} rowKey={rowKey} selected={selected} onSelect={props.onSelect} onRowPress={props.onRowPress}
          onOpen={onOpen} rowClass={rowClass} onKeyDown={onKeyDown} drag={drag} reorder={reorder} emptyMenu={emptyMenu} menu={menu} />
      </div>
      <div className="pane__bar pane__bar--bottom">
        {!props.compact && <div className="buttons">
          <button disabled={!conversation?.canStop} onClick={() => conversation && void run(() => api.stopConversation({ workspaceId: conversation.workspaceId, convId: conversation.id }))}>Stop</button>
          <button disabled={!conversation} onClick={props.onSettings}>Settings…</button>
          <button disabled={!conversation || conversation.workspaceArchived} onClick={() => conversation && props.onRemove(conversation)}>Remove from workspace</button>
        </div>}
        {conversation && !props.compact && <div className="hint">Working in {conversation.cwd}</div>}
        <label className="checkbox">
          <input type="checkbox" checked={props.showArchived} onChange={e => props.onShowArchivedChange(e.target.checked)} />
          Show archived conversations{props.archivedCount > 0 && ` (${props.archivedCount})`}
        </label>
      </div>
    </div>
  );
}

/** Memoized: it only renders again when its props change, so pass stable callbacks (see stablecallback.ts) */
export const ConversationList = memo(ConversationListImpl);
