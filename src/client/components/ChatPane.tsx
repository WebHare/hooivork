/* Shows a Claude conversation as a chat. The items come from the API (getChat) and are fetched again whenever the
   pushed live state says the transcript changed; the text that is streaming in comes with that live state.
   Item HTML is rendered and escaped by the backend (server/chatmodel.ts). */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChatLiveMessage } from "../../shared/protocol.ts";
import { groupToolCalls, isToolGroup, type ToolGroup } from "../../shared/toolgroups.ts";
import { api, type ChatItem } from "../api.ts";
import "../chat/chat.css";
import { useSettings } from "../settings.ts";
import { socket } from "../socket.ts";
import { ContextMenu, type MenuPosition } from "./ContextMenu.tsx";
import { RequestCard } from "./RequestCard.tsx";

function describeActivity(activity: string) {
  return activity && activity !== "Thinking…" && activity !== "Starting…" ? `Using ${activity}…` : activity || "Working…";
}

/** `onSuggestion` gets Claude Code's guess at the next prompt whenever it changes ("" while there is none). `onFork`
    forks the conversation at one of your messages (its transcript id): "Fork from here" in the message's context menu */
export function ChatPane({ taskId, convId, onSuggestion, onFork }: { taskId: string; convId: string; onSuggestion?: (suggestion: string) => void; onFork?: (messageId: string) => void }) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [menu, setMenu] = useState<{ messageId: string; position: MenuPosition } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [live, setLive] = useState<ChatLiveMessage | null>(null);
  const [error, setError] = useState("");
  /** The groups of tool calls you opened, by key. Kept here, so a group stays open while calls are added to it */
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set);
  const { collapseToolCalls } = useSettings();
  const entries = useMemo(() => collapseToolCalls ? groupToolCalls(items) : items, [items, collapseToolCalls]);
  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  useEffect(() => {
    let stopped = false;
    let fetchedVersion = -1;
    let wantedVersion = -1;
    let fetching = false;
    setItems([]);
    setLive(null);
    setError("");
    setMenu(null);
    setOpenGroups(new Set);
    stickToBottom.current = true;

    async function fetchItems() {
      if (fetching)
        return;
      fetching = true;
      try {
        while (!stopped && fetchedVersion < wantedVersion) {
          const chat = await api.getChat({ taskId, convId });
          if (stopped)
            return;
          fetchedVersion = chat.transcriptVersion;
          setItems(chat.items);
          setError("");
        }
      } catch (e) {
        if (!stopped)
          setError((e as Error).message);
      } finally {
        fetching = false;
      }
    }

    const unsubscribe = socket.subscribe(msg => {
      if (msg.type !== "chat.live" || msg.convId !== convId)
        return;
      setLive(msg);
      wantedVersion = msg.transcriptVersion;
      void fetchItems();
    });
    //The backend answers a watch with the current live state, which also triggers the first fetch
    const watch = () => socket.send({ type: "chat.watch", convId });
    const unlisten = socket.onConnection(connected => connected && watch());
    watch();

    return () => {
      stopped = true;
      unsubscribe();
      unlisten();
      socket.send({ type: "chat.watch", convId: null });
    };
  }, [taskId, convId]);

  const suggestion = live && !live.running ? live.suggestion : "";
  useEffect(() => {
    onSuggestion?.(suggestion);
  }, [suggestion, onSuggestion]);
  useEffect(() => () => onSuggestion?.(""), [onSuggestion]);

  //Keep showing the latest text, unless the user scrolled up
  useLayoutEffect(() => {
    if (stickToBottom.current && scroller.current)
      scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [items, live]);

  /** The context menu of a message you sent. With text selected in it, the browser's own menu shows instead, to copy it */
  function onItemContextMenu(event: React.MouseEvent, item: ChatItem) {
    const selection = window.getSelection();
    if (!item.messageId || !onFork || (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)))
      return;
    event.preventDefault();
    setMenu({ messageId: item.messageId, position: { x: event.clientX, y: event.clientY } });
  }

  function toggleGroup(key: string, open: boolean) {
    setOpenGroups(groups => {
      if (groups.has(key) === open)
        return groups;
      const next = new Set(groups);
      if (open)
        next.add(key);
      else
        next.delete(key);
      return next;
    });
  }

  function renderItem(item: ChatItem) {
    return <div key={item.key} className={`chat__item chat__item--${item.role}`} dangerouslySetInnerHTML={{ __html: item.html }}
      onContextMenu={item.messageId ? event => onItemContextMenu(event, item) : undefined} />;
  }

  function renderGroup(group: ToolGroup<ChatItem>) {
    return <details key={`group-${group.key}`} className="chat__item chat__toolgroup" open={openGroups.has(group.key)}
      onToggle={event => toggleGroup(group.key, event.currentTarget.open)}>
      <summary>
        {group.summary}
        {group.failed > 0 && <span className="tool__failed"> · {group.failed} failed</span>}
      </summary>
      <div className="chat__toolgroup-items">{group.items.map(renderItem)}</div>
    </details>;
  }

  function onScroll() {
    const node = scroller.current!;
    stickToBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
  }

  return (
    <div className="chat" ref={scroller} onScroll={onScroll}>
      <div className="chat__content">
        {entries.map(entry => isToolGroup(entry) ? renderGroup(entry) : renderItem(entry))}
        {live?.partialHtml && <div className="chat__item chat__item--assistant chat__partial" dangerouslySetInnerHTML={{ __html: live.partialHtml }} />}
        {live?.requests.map(request => <RequestCard key={request.id} taskId={taskId} convId={convId} request={request} />)}
        {live?.running && !live.requests.length && <div className="chat__status">{describeActivity(live.activity)}</div>}
        {live?.queued.map((message, idx) => <div key={`queued-${idx}`} className="chat__item chat__item--user chat__item--queued" title="Claude reads this when it's done with its current step">
          {message.text}
          {message.images > 0 && <div className="chat__images-note">📎 {message.images === 1 ? "1 image" : `${message.images} images`}</div>}
        </div>)}
        {(live?.error || error) && <div className="chat__error">{live?.error || error}</div>}
      </div>
      {menu && <ContextMenu position={menu.position} onClose={closeMenu}
        items={[{ label: "Fork from here", action: () => onFork?.(menu.messageId) }]} />}
    </div>
  );
}
