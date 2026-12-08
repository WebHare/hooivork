# Slash commands

A message that starts with `/` can be a command instead of a message for Claude. There are two kinds:

- **Hooivork's own commands**, such as `/restart`, `/blocked`, `/resume-after-summary` and `/mcp`. Hooivork runs them
  itself; what each one does is described with its feature (see the table below).
- **Claude Code's commands and skills**, such as `/compact`, `/model` or a skill like `/whbv:pr-review`. Hooivork
  sends them to Claude Code as they are, which runs them.

## `src/hooivork.yaml`

Hooivork's own commands, and which of Claude Code's commands Hooivork doesn't offer, are data, not code: they are
listed in [`src/hooivork.yaml`](../src/hooivork.yaml), the file for things Hooivork configures as data rather than
in its source.

```yaml
slashCommands:
  commands:
    - name: blocked
      argumentHint: <what it waits for>
      description: Mark this conversation as blocked. Hooivork checks when it can go on, and tells you
      startedConversationOnly: true
      entrypoint: server/blockers.ts#blockedCommand
  hidden:
    - heapdump              # debugging Claude Code itself: dumps its JS heap to the Desktop
```

Each command has:

| Key | Meaning |
|---|---|
| `name` | The command, without the slash: letters, digits, `-`, `_` and `:` |
| `description` | One line on what it does, for the menu of the message box (see "Slash commands" in [conversations.md](conversations.md)) |
| `argumentHint` | What to type after it. Without one the command takes no arguments: only the command on its own (spaces around it are fine) is the command, and a longer message that starts with it goes to Claude |
| `startedConversationOnly` | `true`: it can't be the first message of a conversation. Starting one with it is refused, and the menu doesn't offer it for a new conversation |
| `entrypoint` | `<file below src/>#<exported function>`: the code that runs the command |

`hidden` lists commands Claude Code reports that the menu must not offer: internal ones, and those that only work in
Claude Code's terminal app. Each entry has a comment saying why. They still go to Claude Code when you type them.
Everything else Claude Code reports is offered.

The backend reads the file when it starts (`src/server/commands.ts`); a change needs a restart of the backend. The
UI gets it at build time, or on a reload of the page in development (`vite.commands.ts`). The file is validated, with an
error that names the command that is wrong. `npm run build` copies it to `dist/hooivork.yaml`.

## Entrypoints

The first folder of an entrypoint says where the command runs:

- **`client/…`: in the browser.** The function is a `ClientCommand` (`src/shared/commands.ts`): it gets the
  arguments, the workspace and conversation it was typed in (no conversation for a new one) and a function to clear
  the message box, and throws to refuse (the message box shows the error and
  keeps the message). The message box runs it when you send the command, without attachments (with attachments,
  the message goes to Claude). Vite imports these functions into the UI (as the module
  `virtual:hooivork-commands`): a file or export that doesn't exist fails the build.
- **`server/…` or `plugins/…`: in the backend.** The function is a `ServerCommand` (`src/server/commands.ts`). When
  a message to a conversation is the command, `sendMessage` calls it with the arguments, the images and files sent
  along, and the conversation runner. It throws to refuse the message right away (eg. a missing argument), or
  returns what to do:
  - `check(conversation)`, optional: runs while the state is locked, before anything is stored. Throw to refuse
    (eg. Claude is still working).
  - `run(turn)`: runs instead of the turn the message would have started, with that turn's options (the
    conversation's session, folders, model and permission mode, the message as sent, the stored files). Eg.
    `/blocked` starts that turn with a different prompt.

  Any command of this kind can't start a new conversation.

The function lives with its feature, and is exported under the name in the yaml:

| Command | Entrypoint | Described in |
|---|---|---|
| `/restart` | `client/restart.ts#restartCommand` | "The /restart command" in [architecture.md](architecture.md) |
| `/blocked` | `server/blockers.ts#blockedCommand` | "Blockers" in [conversations.md](conversations.md) |
| `/resume-after-summary` | `server/summaryresume.ts#resumeAfterSummary` | "Resuming after a summary" in [conversations.md](conversations.md) |
| `/mcp` | `client/mcp.ts#mcpCommand` | "MCP servers" in [conversations.md](conversations.md) |

## Adding a command

1. Write the function in the module of its feature, typed `ClientCommand` or `ServerCommand`, and export it.
2. Add the command to `slashCommands.commands` in `src/hooivork.yaml`, with its entrypoint.
3. Describe what it does in the document of its feature, and add it to the table above.

`test/commands.test.ts` checks that every entrypoint in the yaml exports a function.
