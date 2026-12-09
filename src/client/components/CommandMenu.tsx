/* The menu of slash commands above the message box: while the message is "/" and the start of a command's name, it
   lists the commands that match, with their argument hint and a short description. MessageBox handles the keys (see
   useCommandMenu); clicking a command inserts it. See "Slash commands" in doc/conversations.md */

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { commands as ownCommands } from "virtual:hooivork-commands";
import { filterSlashCommands, getCommandQuery, toSlashCommandInfo, type SlashCommandInfo } from "../../shared/commands.ts";
import { api } from "../api.ts";

const hooivorkCommands = toSlashCommandInfo(ownCommands);

/** How long Claude Code's commands of a workspace or conversation are kept in the browser */
const cacheMs = 60_000;
const claudeCommands = new Map<string, { at: number; commands: Promise<SlashCommandInfo[]> }>();

/** Claude Code's commands for the conversation (or a new conversation of the workspace), fetched once the menu
    opens. Without them (yet, or Claude Code couldn't list them) the menu has Hooivork's own */
function useClaudeCommands(workspaceId: string, convId: string, wanted: boolean) {
  const [loaded, setLoaded] = useState<{ key: string; commands: SlashCommandInfo[] | null }>({ key: "", commands: null });
  const key = `${workspaceId}/${convId}`;
  useEffect(() => {
    if (!wanted || !workspaceId)
      return;
    let cached = claudeCommands.get(key);
    if (!cached || Date.now() - cached.at > cacheMs) {
      cached = { at: Date.now(), commands: api.getSlashCommands({ workspaceId, ...convId ? { convId } : {} }) };
      claudeCommands.set(key, cached);
    }
    let current = true;
    cached.commands.then(commands => current && setLoaded({ key, commands }), () => {
      claudeCommands.delete(key);
      if (current)
        setLoaded({ key, commands: [] });
    });
    return () => { current = false; };
  }, [key, wanted]);
  return loaded.key === key ? loaded.commands : null;
}

/** The state of the menu for the message box. `convId`: the selected conversation, "" for a new one */
export function useCommandMenu({ workspaceId, convId, message, enabled, insert }: {
  workspaceId: string;
  convId: string;
  message: string;
  /** The message box can be typed in */
  enabled: boolean;
  /** Replace the message by this */
  insert: (text: string) => void;
}) {
  const typed = enabled ? getCommandQuery(message) : null;
  /** The message you closed the menu for with Escape: it stays closed until you type */
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const claude = useClaudeCommands(workspaceId, convId, typed !== null);
  const open = typed !== null && dismissed !== message;
  const matches = open ? filterSlashCommands([...hooivorkCommands, ...claude ?? []], typed, Boolean(convId)) : [];
  useEffect(() => setSelected(0), [typed]);
  const current = matches[Math.min(selected, matches.length - 1)];
  const choose = (command: SlashCommandInfo) => insert(`/${command.name} `);

  /** Handle a key in the message box. True if the menu took it */
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!open || e.nativeEvent.isComposing)
      return false;
    if (e.key === "Escape") {
      setDismissed(message);
      e.preventDefault();
      return true;
    }
    if (!matches.length)
      return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      setSelected((matches.indexOf(current) + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
      e.preventDefault();
      return true;
    }
    //Enter on the command you typed in full sends it, like any message
    if ((e.key === "Tab" && !e.shiftKey) || (e.key === "Enter" && !e.shiftKey && !(e.metaKey || e.ctrlKey || e.altKey) && current.name !== typed)) {
      choose(current);
      e.preventDefault();
      return true;
    }
    return false;
  }

  return { open: open && (matches.length > 0 || claude === null), matches, current, loading: claude === null, choose, onKeyDown };
}

const sourceLabels: Record<SlashCommandInfo["source"], string> = { hooivork: "Hooivork", claude: "Claude Code", skill: "skill" };

export function CommandMenu({ menu }: { menu: ReturnType<typeof useCommandMenu> }) {
  const list = useRef<HTMLUListElement>(null);
  const optionPrefix = useId();
  const currentIndex = menu.current ? menu.matches.indexOf(menu.current) : -1;
  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [currentIndex]);
  if (!menu.open)
    return null;
  return (
    <div className="command-menu">
      <ul ref={list} role="listbox" aria-label="Commands" className="command-menu__list">
        {menu.matches.map((command, index) => (
          <li key={command.name} id={`${optionPrefix}-${index}`} role="option" aria-selected={index === currentIndex}
            className="command-menu__item" title={command.description}
            //Keep the focus in the message box
            onMouseDown={e => e.preventDefault()} onClick={() => menu.choose(command)}>
            <span className="command-menu__name">/{command.name}</span>
            {command.argumentHint && <span className="command-menu__hint">{command.argumentHint}</span>}
            <span className="command-menu__description">{command.description}</span>
            <span className={`command-menu__source command-menu__source--${command.source}`}>{sourceLabels[command.source]}</span>
          </li>
        ))}
      </ul>
      {menu.loading && <div className="command-menu__loading">Loading Claude Code's commands…</div>}
      {menu.current && <div className="command-menu__details">{menu.current.description}</div>}
    </div>
  );
}
