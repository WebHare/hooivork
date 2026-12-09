/* Shows a terminal conversation. React only renders the frame: the terminal itself is plain DOM code, see
   terminal/session.ts. The command log next to it can be resized and collapsed; its size is remembered in this
   browser, for all terminals together. */

import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { Group, Panel, Separator, useDefaultLayout, usePanelRef } from "react-resizable-panels";
import { TerminalSession } from "../terminal/session.ts";
import "../terminal/terminal.css";

/** Width of the command log when collapsed: just enough for the button that expands it again */
const collapsedWidth = 26;

/** An `archived` terminal is read-only: its shell can't be resumed */
export function TerminalPane({ workspaceId, convId, archived }: { workspaceId: string; convId: string; archived: boolean }) {
  const commands = useRef<HTMLOListElement>(null);
  const banner = useRef<HTMLDivElement>(null);
  const bannerText = useRef<HTMLSpanElement>(null);
  const resume = useRef<HTMLButtonElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const sidebar = usePanelRef();
  const [collapsed, setCollapsed] = useState(false);
  const layout = useDefaultLayout({ id: "hooivork.terminal", storage: localStorage });
  const session = useRef<TerminalSession | null>(null);

  useEffect(() => {
    const created = new TerminalSession({
      commands: commands.current!,
      banner: banner.current!,
      bannerText: bannerText.current!,
      resume: resume.current!,
      screen: screen.current!
    }, workspaceId, convId, archived);
    session.current = created;
    return () => created.dispose();
  }, [workspaceId, convId]); //changes of `archived` go through setArchived

  useEffect(() => session.current?.setArchived(archived), [archived]);

  function toggle() {
    if (sidebar.current?.isCollapsed())
      sidebar.current.expand();
    else
      sidebar.current?.collapse();
  }

  return (
    <Group id="terminal" orientation="horizontal" className="term" defaultLayout={layout.defaultLayout} onLayoutChanged={layout.onLayoutChanged}>
      <Panel id="commands" panelRef={sidebar} defaultSize={240} minSize={120} maxSize="60%" collapsible collapsedSize={collapsedWidth}
        groupResizeBehavior="preserve-pixel-size" onResize={() => setCollapsed(sidebar.current?.isCollapsed() ?? false)}>
        {/* The list stays in the document when collapsed: the terminal keeps filling it */}
        <aside className={`term__sidebar ${collapsed ? "term__sidebar--collapsed" : ""}`}>
          <div className="term__sidebarhead">
            <span className="term__sidebartitle">Commands</span>
            <button type="button" className="term__toggle" onClick={toggle} title={collapsed ? "Show the commands" : "Hide the commands"}
              aria-label={collapsed ? "Show the commands" : "Hide the commands"} aria-expanded={!collapsed}>{collapsed ? "›" : "‹"}</button>
          </div>
          <ol className="term__commands" ref={commands} />
        </aside>
      </Panel>
      <Separator className="term__separator" />
      <Panel id="screen" minSize="30%">
        <div className="term__main">
          <div className="term__banner" ref={banner} hidden>
            <span className="term__bannertext" ref={bannerText} />
            <button type="button" className="term__resume" ref={resume} hidden>Resume</button>
          </div>
          <div className="term__screen" ref={screen} />
        </div>
      </Panel>
    </Group>
  );
}
