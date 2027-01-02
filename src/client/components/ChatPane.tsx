/* Shows a Claude conversation as a chat. The items come from the API (getChat) and are fetched again whenever the
   pushed live state says the transcript changed; the text that is streaming in comes with that live state.
   Item HTML is rendered and escaped by the backend (server/chatmodel.ts). Links to files in it open the inline
   viewer (chat/fileviewer.ts) or the editor, see "File references" in doc/ui.md. Links to conversations go there in
   the app (links.ts) */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChatLiveMessage } from "../../shared/protocol.ts";
import { groupToolCalls, isToolGroup, type ToolGroup } from "../../shared/toolgroups.ts";
import { api, type ChatItem, type ClaudeTask, type ContextStats, type TurnUsage } from "../api.ts";
import "../chat/chat.css";
import { useBottomUp } from "../chat/bottomup.ts";
import { createVersionedFetcher } from "../chat/versionedfetch.ts";
import { useKeepDetailsOpen } from "../chat/opendetails.ts";
import { FileViewer, getFileLinks, type RefPosition, type ViewerSource } from "../chat/fileviewer.ts";
import { hostOpensFiles, openInEditor, useCanOpenInEditor } from "../editor.ts";
import { getConversationLink, hostOpensLinks, openConversationLink, takeChatAnchor, useChatAnchor } from "../links.ts";
import { useSettings } from "../settings.ts";
import { socket } from "../socket.ts";
import { ContextMenu, type MenuItem, type MenuPosition } from "./ContextMenu.tsx";
import { FindBar } from "./FindBar.tsx";
import { RequestCard } from "./RequestCard.tsx";
import { TurnUsageBadge } from "./TurnUsageBadge.tsx";
import { PageFrame } from "../chat/PageFrame.tsx";

/** The transcript id of the message a chat item comes from: its key is "<id>-<block index>", "<id>-images" or "<id>-page<block index>" */
function getMessageId(entry: ChatItem | ToolGroup<ChatItem>) {
  return isToolGroup(entry) ? "" : entry.key.replace(/-(\d+|images|page\d+)$/, "");
}

/** What Claude does now: the tool it uses, or what the backend says as it is (ending in "…", eg. "Thinking…") */
function describeActivity(activity: string) {
  return activity && !activity.endsWith("…") ? `Using ${activity}…` : activity || "Working…";
}

/** `onSuggestion` gets Claude Code's guess at the next prompt whenever it changes ("" while there is none). `onFork`
    forks the conversation at one of your messages (its transcript id): "Fork from here" in the message's context menu.
    `onCancelQueued` cancels a message sent while Claude works that it hasn't read yet (its id in the live state).
    `onChangeKey` gets a key that changes after each tool use (the transcript changed) and when Claude waits for the
    user (a question or a permission request, or the turn ends): then what changed in the files may have changed.
    `onContext` gets the conversation's context and prompt cache stats whenever they change (null before the first
    response), and whether a turn runs. `onTasks` gets Claude's own task list whenever it changes (see TaskBar.tsx). `findRequest` shows the find bar while it isn't 0; increase it to put the focus
    in its field. `onFindClose`: the user closed it */
/** Whether the page comes from a backend on this machine (the browser on localhost, or the Electron app): only then
    can it show a file in the file manager here */
const backendIsLocal = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
const revealLabel = /Mac/.test(navigator.platform) ? "Show in Finder" : /Win/.test(navigator.platform) ? "Show in Explorer" : "Show in folder";

export function ChatPane({ workspaceId, convId, findRequest = 0, onFindClose, onSuggestion, onFork, onCancelQueued, onChangeKey, onContext, onTasks }: { workspaceId: string; convId: string; findRequest?: number; onFindClose?: () => void; onSuggestion?: (suggestion: string) => void; onFork?: (messageId: string) => void; onCancelQueued?: (messageId: string) => void; onChangeKey?: (key: string) => void; onContext?: (context: ContextStats | null, running: boolean) => void; onTasks?: (tasks: ClaudeTask[]) => void }) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [context, setContext] = useState<ContextStats | null>(null);
  const [turns, setTurns] = useState<TurnUsage[]>([]);
  const [tasks, setTasks] = useState<ClaudeTask[]>([]);
  const [menu, setMenu] = useState<{ items: MenuItem[]; position: MenuPosition } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [live, setLive] = useState<ChatLiveMessage | null>(null);
  const [error, setError] = useState("");
  /** The groups of tool calls and the subagents (as "agent-<key>") you opened, by key. Kept here, so a group stays open
      while calls are added to it */
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set);
  const { collapseToolCalls, showThinking } = useSettings();
  /** Items (the chat's, or a subagent's) as they are drawn: without thinking unless it's shown, tool calls grouped */
  const toEntries = useCallback((shownItems: readonly ChatItem[]) => {
    const shown = showThinking ? shownItems : shownItems.filter(item => item.role !== "thinking");
    return collapseToolCalls ? groupToolCalls(shown) : shown;
  }, [collapseToolCalls, showThinking]);
  const entries = useMemo(() => toEntries(items), [items, toEntries]);
  /** The conversation whose items were fetched (at least once): until they are for this one, they aren't loaded */
  const [loadedFor, setLoadedFor] = useState("");
  const loaded = loadedFor === convId;
  /** A spot a link leads to (see useChatAnchor), and the key of the item shown for it, highlighted for a moment */
  const anchorRequest = useChatAnchor(convId);
  const [highlighted, setHighlighted] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  /** The strip next to the scrollbar that shows where the find bar's hits are */
  const findTicks = useRef<HTMLDivElement>(null);
  const finding = findRequest > 0;
  const stickToBottom = useRef(true);
  /** Which entries are drawn: from the bottom up, see chat/bottomup.ts */
  const bottomUp = useBottomUp({ count: entries.length, ready: loaded, resetKey: convId, scroller, content, sticksToBottom: () => stickToBottom.current });
  /** The open inline viewer of a file reference. Kept across renders: when React replaces a message's HTML, the
      viewer is put back at the same reference */
  const viewer = useRef<FileViewer | null>(null);
  /** The keys of the items the chat opened with. A page (show_page) among them isn't new: it doesn't load by itself */
  const initialKeys = useRef<ReadonlySet<string>>(new Set);

  useEffect(() => {
    setItems([]);
    setContext(null);
    setTurns([]);
    setTasks([]);
    setLive(null);
    setError("");
    setMenu(null);
    setOpenGroups(new Set);
    setLoadedFor("");
    setHighlighted("");
    stickToBottom.current = true;
    viewer.current?.dispose();
    viewer.current = null;

    let first = true;
    const fetcher = createVersionedFetcher({
      fetch: async () => {
        const chat = await api.getChat({ workspaceId, convId });
        return { version: chat.transcriptVersion, items: chat.items, context: chat.context, turns: chat.turns, tasks: chat.tasks };
      },
      onResult: chat => {
        if (first) {
          initialKeys.current = new Set(chat.items.map(item => item.key));
          first = false;
        }
        setItems(chat.items);
        setLoadedFor(convId);
        setContext(chat.context);
        setTurns(chat.turns ?? []); //a backend from before this change sends none
        //The same list again (most fetches): keep it, so the bar isn't drawn again
        setTasks(previous => JSON.stringify(previous) === JSON.stringify(chat.tasks ?? []) ? previous : chat.tasks ?? []);
        setError("");
      },
      onError: e => setError(e.message)
    });
    //Fetch right away, without waiting for the live state: it only fetches again if its version is newer
    fetcher.want(0);

    const unsubscribe = socket.subscribe(msg => {
      if (msg.type !== "chat.live" || msg.convId !== convId)
        return;
      setLive(msg);
      fetcher.want(msg.transcriptVersion);
    });
    //The backend answers a watch with the current live state
    const watch = () => socket.send({ type: "chat.watch", convId });
    const unlisten = socket.onConnection(connected => connected && watch());
    watch();

    return () => {
      fetcher.stop();
      unsubscribe();
      unlisten();
      socket.send({ type: "chat.watch", convId: null });
    };
  }, [workspaceId, convId]);

  const suggestion = live && !live.running ? live.suggestion : "";
  useEffect(() => {
    onSuggestion?.(suggestion);
  }, [suggestion, onSuggestion]);
  useEffect(() => () => onSuggestion?.(""), [onSuggestion]);

  const running = Boolean(live?.running);
  useEffect(() => {
    onContext?.(context, running);
  }, [context, running, onContext]);
  useEffect(() => () => onContext?.(null, false), [onContext]);

  useEffect(() => {
    onTasks?.(tasks);
  }, [tasks, onTasks]);
  useEffect(() => () => onTasks?.([]), [onTasks]);

  //Put the file viewer back if React replaced the HTML of its message (or the message moved into a group)
  useLayoutEffect(() => {
    const open = viewer.current;
    if (!open || open.isConnected())
      return;
    const link = findRef(open.position);
    if (link && link.dataset.file === open.file)
      open.place(link);
    else
      closeViewer();
  });

  useKeepDetailsOpen(content, convId, items);

  const changeKey = live ? `${live.transcriptVersion}/${live.requests.length}/${live.running}` : "";
  useEffect(() => {
    onChangeKey?.(changeKey);
  }, [changeKey, onChangeKey]);

  /* Go to the spot a link leads to, once the items are there: open its group of tool calls, and highlight it. It is
     scrolled into view below, once it's rendered. Not found (eg. compacted away): the chat just opens */
  useEffect(() => {
    if (!anchorRequest || !loaded)
      return;
    takeChatAnchor(anchorRequest);
    const item = items.find(i => i.key === anchorRequest.anchor || i.toolUseId === anchorRequest.anchor);
    if (!item)
      return;
    const index = entries.findIndex(entry => entry === item || (isToolGroup(entry) && entry.items.includes(item)));
    const group = entries[index];
    if (group && isToolGroup(group))
      toggleGroup(group.key, true);
    stickToBottom.current = false;
    if (index >= 0)
      bottomUp.showIndex(index); //it may not be drawn yet
    setHighlighted(item.key);
  }, [anchorRequest, loaded, items, entries, bottomUp.showIndex]);

  useEffect(() => {
    if (!highlighted)
      return;
    content.current?.querySelector<HTMLElement>(`.chat__item[data-key="${CSS.escape(highlighted)}"]`)?.scrollIntoView({ block: "center" });
    const timer = setTimeout(() => setHighlighted(""), 2500);
    return () => clearTimeout(timer);
  }, [highlighted]);

  //Keep showing the latest text, unless the user scrolled up
  useLayoutEffect(() => {
    if (stickToBottom.current && scroller.current)
      scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [items, live]);

  //The find bar takes some height: a chat at the bottom stays there
  useLayoutEffect(() => {
    if (stickToBottom.current && scroller.current)
      scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [finding]);

  /** Find searches what is drawn, so while its bar is there everything is. It starts when that's done, and what you
      look at is back in its place */
  const [findReady, setFindReady] = useState(false);
  useLayoutEffect(() => {
    if (finding && loaded)
      bottomUp.showAll();
    setFindReady(finding && loaded && bottomUp.first === 0);
  }, [finding, loaded, bottomUp.first, bottomUp.showAll]);

  useEffect(() => () => {
    viewer.current?.dispose();
    viewer.current = null;
  }, []);

  /** Esc closes the file viewer, unless you're typing somewhere */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (event.key !== "Escape" || !viewer.current || event.defaultPrevented)
        return;
      if (target && target !== document.body && !scroller.current?.contains(target))
        return;
      event.preventDefault();
      closeViewer();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  //Without an editor (no plugin adds one) there is no Open in editor
  const canOpen = useCanOpenInEditor();
  const viewerSource: ViewerSource = {
    loadFile: (file, line) => api.getFileView({ workspaceId, convId, path: file, line }),
    loadDiff: file => api.getFileDiff({ workspaceId, convId, path: file }),
    openInEditor: canOpen ? openInEditor : undefined
  };

  /** Where a file link is: its chat item and its index among the item's file links. null in the streaming text */
  function getRefPosition(link: HTMLAnchorElement): RefPosition | null {
    const item = link.closest<HTMLElement>(".chat__item[data-key]");
    if (!item)
      return null;
    return { itemKey: item.dataset.key!, index: getFileLinks(item).indexOf(link) };
  }

  function findRef(position: RefPosition) {
    const item = [...content.current?.querySelectorAll<HTMLElement>(".chat__item[data-key]") ?? []].find(node => node.dataset.key === position.itemKey);
    return item ? getFileLinks(item)[position.index] ?? null : null;
  }

  function closeViewer() {
    const open = viewer.current;
    viewer.current = null;
    open?.dispose();
  }

  /** Open the inline viewer at a file link, or close it if it is open there */
  function toggleViewer(link: HTMLAnchorElement) {
    const position = getRefPosition(link);
    if (!position)
      return;
    const open = viewer.current;
    closeViewer();
    if (open && open.position.itemKey === position.itemKey && open.position.index === position.index)
      return;
    //Closing put the message's HTML back: find the link again
    const fresh = findRef(position);
    if (!fresh)
      return;
    const created = new FileViewer(fresh, position, viewerSource, () => {
      if (viewer.current === created)
        viewer.current = null;
    });
    viewer.current = created;
    created.focus();
  }

  function onContentClick(event: React.MouseEvent) {
    const target = event.target as HTMLElement;
    if (target.closest(".fileview"))
      return;
    //A link to a conversation or workspace of this Hooivork goes there in the app. With Cmd/Ctrl/Shift the browser
    //opens it in a new tab or window as usual
    const anchor = target.closest<HTMLAnchorElement>("a[href]:not(.file-link)");
    const conversationLink = anchor && getConversationLink(anchor.getAttribute("href")!);
    if (conversationLink) {
      if (hostOpensLinks() || !(event.metaKey || event.ctrlKey || event.shiftKey)) {
        event.preventDefault();
        openConversationLink(conversationLink);
      }
      return;
    }
    const link = target.closest<HTMLAnchorElement>("a.file-link");
    if (!link)
      return;
    event.preventDefault();
    const file = link.dataset.file;
    if (!file)
      return; //not found in the work folders
    const line = Number(link.dataset.line) || undefined;
    //A line number in the diff of an edit only opens the editor: a viewer doesn't fit inside the diff
    if (link.classList.contains("file-link--editor")) {
      if (canOpen)
        openInEditor(file, line);
      return;
    }
    //In VS Code, or with Cmd/Ctrl, open it in the editor. The streaming text changes too often to put a viewer in it
    const viewable = getRefPosition(link) !== null;
    if (canOpen && (hostOpensFiles() || event.metaKey || event.ctrlKey || !viewable))
      openInEditor(file, line);
    else if (viewable)
      toggleViewer(link);
  }

  /** The context menu of a file link */
  function fileLinkMenu(link: HTMLAnchorElement, position: MenuPosition) {
    const file = link.dataset.file!;
    const line = Number(link.dataset.line) || undefined;
    const endLine = Number(link.dataset.endLine) || undefined;
    const viewable = getRefPosition(link) !== null && !link.classList.contains("file-link--editor");
    const isOpen = viewer.current?.getLink() === link;
    const items: MenuItem[] = [
      { label: isOpen ? "Close the viewer" : "View here", action: () => toggleViewer(link), disabled: !viewable },
      ...canOpen ? [{ label: "Open in editor", action: () => openInEditor(file, line) }] : [],
      "separator",
      ...backendIsLocal ? [{ label: revealLabel, action: () => void api.revealFile({ workspaceId, convId, path: file }).catch((e: Error) => window.alert(e.message)) }] : [],
      { label: "Copy path", action: () => void navigator.clipboard.writeText(file + (line ? `:${line}` : "")) }
    ];
    setMenu({ items, position });
    //The permalink needs git: add it when it's known
    api.getFileWebLink({ workspaceId, convId, path: file, line, endLine }).then(webLink => {
      if (webLink)
        setMenu(current => current?.items === items
          ? { position, items: [...items, { label: `Copy ${webLink.kind} link`, action: () => void navigator.clipboard.writeText(webLink.url) }] }
          : current);
    }, () => { /* no link then */ });
  }

  function onContentContextMenu(event: React.MouseEvent) {
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a.file-link[data-file]");
    if (!link || (event.target as HTMLElement).closest(".fileview"))
      return;
    event.preventDefault();
    event.stopPropagation();
    fileLinkMenu(link, { x: event.clientX, y: event.clientY });
  }

  /** The context menu of a message you sent. With text selected in it, the browser's own menu shows instead, to copy it */
  function onItemContextMenu(event: React.MouseEvent, item: ChatItem) {
    const selection = window.getSelection();
    const messageId = item.messageId;
    if (!messageId || !onFork || (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)))
      return;
    event.preventDefault();
    setMenu({ items: [{ label: "Fork from here", action: () => onFork(messageId) }], position: { x: event.clientX, y: event.clientY } });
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

  function renderItem(item: ChatItem): React.ReactNode {
    if (item.subagent)
      return renderSubagent(item, item.subagent);
    //A page is drawn by React, not as HTML: replacing the HTML would reload it
    if (item.role === "page" && item.page && item.toolUseId)
      return <div key={item.key} data-key={item.key} className={`chat__item chat__item--page${item.key === highlighted ? " chat__item--highlighted" : ""}`}>
        <PageFrame workspaceId={workspaceId} convId={convId} id={item.toolUseId} page={item.page} autoLoad={!initialKeys.current.has(item.key)} />
      </div>;
    return <div key={item.key} data-key={item.key} className={`chat__item chat__item--${item.role}${item.key === highlighted ? " chat__item--highlighted" : ""}`} dangerouslySetInnerHTML={{ __html: item.html }}
      onContextMenu={item.messageId ? event => onItemContextMenu(event, item) : undefined} />;
  }

  /** An Agent call: its line, that you can expand to what its subagent did. Drawn by React, so it stays open while the
      subagent works. Its items are only drawn while it is open, or to find text in them */
  function renderSubagent(item: ChatItem, subagent: NonNullable<ChatItem["subagent"]>) {
    const openKey = `agent-${item.key}`;
    const open = openGroups.has(openKey);
    return <details key={item.key} data-key={item.key} className={`chat__item chat__item--tool chat__subagent chat__subagent--${subagent.status}${item.key === highlighted ? " chat__item--highlighted" : ""}`}
      open={open} onToggle={event => toggleGroup(openKey, event.currentTarget.open)}>
      <summary dangerouslySetInnerHTML={{ __html: item.html }} />
      {(open || finding) && <div className="chat__subagent-items">
        {toEntries(subagent.items).map(entry => isToolGroup(entry) ? renderGroup(entry) : renderItem(entry))}
      </div>}
    </details>;
  }

  function renderGroup(group: ToolGroup<ChatItem>): React.ReactNode {
    return <details key={`group-${group.key}`} className="chat__item chat__toolgroup" open={openGroups.has(group.key)}
      onToggle={event => toggleGroup(group.key, event.currentTarget.open)}>
      <summary>
        {group.summary}
        {group.failed > 0 && <span className="tool__failed"> · {group.failed} failed</span>}
      </summary>
      <div className="chat__toolgroup-items">{group.items.map(renderItem)}</div>
    </details>;
  }

  /** The entries that are drawn (from `bottomUp.first` on), with the usage of each turn ($) after its last entry:
      before the entry that starts the next turn, or at the end. Not for a turn that still runs */
  function renderEntries() {
    const turnsById = new Map(turns.filter(turn => turn.messageId).map(turn => [turn.messageId, turn]));
    const rendered: React.ReactNode[] = [];
    let current: TurnUsage | null = null;
    for (const [index, entry] of entries.entries()) {
      const messageId = getMessageId(entry);
      const starts = turnsById.get(messageId);
      if (starts && starts !== current) {
        if (current && index > bottomUp.first) //the turn's last entry is drawn
          rendered.push(<TurnUsageBadge key={`usage-${current.messageId}`} usage={current} />);
        current = starts;
      }
      if (index >= bottomUp.first)
        rendered.push(isToolGroup(entry) ? renderGroup(entry) : renderItem(entry));
    }
    if (current && !live?.running && current === turns.at(-1) && rendered.length)
      rendered.push(<TurnUsageBadge key={`usage-${current.messageId}`} usage={current} />);
    return rendered;
  }

  function onScroll() {
    const node = scroller.current!;
    stickToBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
    bottomUp.onScroll();
  }

  return (
    <div className="chatpane">
      {finding && <FindBar key={convId} content={content} scroller={scroller} ticks={findTicks} ready={findReady} focusRequest={findRequest} onClose={() => onFindClose?.()} />}
      <div className="chatpane__view">
        <div className="chat" ref={scroller} onScroll={onScroll}>
          <div className="chat__content" ref={content} onClick={onContentClick} onContextMenu={onContentContextMenu}>
            {renderEntries()}
            {showThinking && live?.partialThinkingHtml && <div className="chat__item chat__item--thinking chat__partial" data-partial="thinking" dangerouslySetInnerHTML={{ __html: live.partialThinkingHtml }} />}
            {live?.partialHtml && <div className="chat__item chat__item--assistant chat__partial" data-partial="text" dangerouslySetInnerHTML={{ __html: live.partialHtml }} />}
            {live?.requests.map(request => <RequestCard key={request.id} workspaceId={workspaceId} convId={convId} request={request} />)}
            {live?.running && !live.requests.length && <div className="chat__status">{describeActivity(live.activity)}</div>}
            {live?.queued.map(message => <div key={message.id} className="chat__item chat__item--user chat__item--queued" title="Claude reads this when it's done with its current step">
              {onCancelQueued && <button className="chat__queued-cancel" title="Cancel this message and put it back in the message box" aria-label="Cancel this message" onClick={() => onCancelQueued(message.id)}>✕</button>}
              {message.text}
              {message.images + message.files > 0 && <div className="chat__images-note">📎 {[
                message.images > 0 && (message.images === 1 ? "1 image" : `${message.images} images`),
                message.files > 0 && (message.files === 1 ? "1 file" : `${message.files} files`)
              ].filter(Boolean).join(", ")}</div>}
            </div>)}
            {(live?.error || error) && <div className="chat__error">{live?.error || error}</div>}
          </div>
          {menu && <ContextMenu position={menu.position} onClose={closeMenu} items={menu.items} />}
        </div>
        <div className="find__ticks" ref={findTicks} aria-hidden="true" />
      </div>
    </div>
  );
}
