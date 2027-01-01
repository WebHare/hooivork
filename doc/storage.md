# Storage: ~/.hooivork

Everything Hooivork stores is in `~/.hooivork/`. Set the environment variable `HOOIVORK_HOME` to use another
folder (the tests and second instances for development do).

Hooivork used to be called UniCoder, and kept its data in `~/.unicoder/`. When `~/.hooivork/` doesn't exist yet
(and `HOOIVORK_HOME` isn't set), the backend moves `~/.unicoder/` there when it starts. Stop the old backend
before starting the new one. The browser moves what it remembered under the old name (`unicoder.<key>` in
`localStorage`) too. The login cookie got a new name (`hooivork_token_<port>`), so open the URL the backend
prints (or `/?token=<the token>`) once more; the token itself stays the same.

The workspaces file and folder used to be named after tasks: `tasks.yml` (and its backup `tasks.yml.pre-merge`)
and `tasks/`. When the backend starts, it renames each of them to `workspaces.yml`, `workspaces.yml.pre-merge`
and `workspaces/`, unless something with the new name already exists (`renameOldTaskFiles` in `config.ts`). This
happens in `HOOIVORK_HOME` too. Stop the old backend before starting the new one.

```
~/.hooivork/
  config.yml                         configuration (you edit this)
  settings.yml                       the settings changed in the UI (the backend writes this)
  plugins.yml                        the enabled plugins and their settings (the backend writes this)
  models.json                        the context window Claude Code last reported per model (the backend writes this)
  workspaces.yml                     the workspaces and their folders
  token                              the access token
  devices.yml                        the paired devices, see "Paired devices" in architecture.md (the backend writes this)
  inbox.yml                          the messages between conversations, see below
  inbox/
    <message id>/                    the files attached to such a message, see below
  workspaces/
    <workspace id>/                       everything else of one workspace
      conversations.yml              its conversations, see "workspaces.yml" below
      conversations/
        <conversation id>.html       the readable log of one Claude conversation
        <conversation id>.files/     the files handed over with it: sent along with its messages, or from the draft it was started from (see below)
        <conversation id>.browser/   the profile of its browser: cookies, storage, logins, cache (see browser.md); in the Electron app its session is in `electron/` there (see electron.md)
        <conversation id>.blockers/  the history of the checks of its blockers (see "Blockers" in conversations.md)
          <blocker id>/
            <time>.jsonl             one check: every message it got, as JSON lines (the newest blockerMaxChecks)
      drafts.json                    the unsent texts in the message box, see below
      drafts/
        <draft id>/                  the files attached to a draft for a new conversation, see below
      <plugin name>/                 what a plugin keeps for the workspace, eg. vscode/ (see plugins.md)
```

Only Hooivork writes here. Claude is told so (in the instructions of Hooivork's MCP server, see `tools.ts`): files
it wants to hand to another conversation go through a draft's attachments (see below), not into a folder of its
own here.

The rule: `workspaces.yml` only lists the workspaces, everything else of a workspace goes into its own folder
`workspaces/<workspace id>/`. Deleting a workspace deletes that folder. Moving a conversation to another workspace (see "Moving a
conversation" in [ui.md](ui.md)) moves its entry in `conversations.yml` and its log along, and the
history of its blockers.

`drafts.json` holds the drafts of the message box (see "Drafts" in [ui.md](ui.md)): per conversation id, and for
each draft for a new conversation under its draft id (`new-` and 12 hex digits), the text with its selection
(`selectionStart`, `selectionEnd`, offsets in UTF-16 code units as the browser counts them, and
`selectionDirection`). A draft for a new conversation also has its `number` (shown as "Draft #<number>"; the
backend keeps the one it was saved with first, and gives the lowest free one if that is missing or taken) and
`created`. It can have a title, `name` (set by `hooivork run --draft --title`, see "Drafts" in
[ui.md](ui.md)): only the backend sets it, a browser saving the draft keeps it. Older versions had one draft for a new conversation, under `""`: it is read as the draft
`new-000000000000` with the lowest free number.

**Files handed over** to a new conversation: Claude's `draft_new_conversation` can attach files to the draft it
adds (`attachments`, absolute paths; see "Conversations drafted by Claude" in [conversations.md](conversations.md)).
The backend checks them before it copies anything: at most 20 files, each a regular file (a symlink counts as what
it points to, a folder or device is refused) of at most 10 MB, and at most 25 MB together. It copies them into
`drafts/<draft id>/`, each under the name of the original, with ` (2)`, ` (3)` … before the extension when two have
the same name (compared without case), and lists them in the draft (`files: [{ name, size }]`). Their lifetime is
the draft's:

- A draft with files stays while its text is empty (a browser saving an empty text doesn't remove it). Removing
  its last file removes a draft without text.
- **Discarding** the draft deletes its folder. So does deleting the workspace.
- **Sending** it moves the folder to `conversations/<conversation id>.files/`, where the files stay as long as the
  conversation: they move along when it moves to another workspace (the paths in its transcript then point to the
  old place), and are deleted when it is removed or its workspace is deleted. Archiving keeps them.
- What a browser sends never changes the list of files, and a file is only removed by a name the draft lists, so no
  path from the browser is used. A draft with no text is removed, and so
is the file when the last one is. Written by `src/server/drafts.ts` only, one write at a time per workspace and atomically
(through `drafts.json.tmp`).

**Files sent along with a message** (pasted or dropped into the message box, see "Files in a message" in
[conversations.md](conversations.md)) are stored in `conversations/<conversation id>.files/` too, when the message
is sent (`src/server/promptfiles.ts`): at most 20 per message, of at most 10 MB each and 25 MB together, under the
last part of their name, with ` (2)`, ` (3)` … when the folder has that name already. They stay as long as the
conversation, like the files of a draft. Only the files of a queued message you cancel are deleted again (and the
folder, if that leaves it empty).

`inbox.yml` holds the **messages between conversations** (see "Messages between conversations" in
[conversations.md](conversations.md)), for all workspaces in one file, as a message can go from one workspace to
another. `messages`: the ones that wait, each with its `id` (12 hex digits), the `workspaceId` and `target` (a
conversation id, or a draft's id `new-<hex>`) it waits in, `from` (workspace, conversation and its name), `text`,
`received`, and as the user handles it `editedText`, `editing`, `attached` and a `newer` version. `history`: a
record per message sent (who to, a snippet, and once it's handled its `outcome` and whether the sender was told), for
`list_sent_messages`; records of handled messages are kept for 14 days. Files attached to a message are copied (with
the limits of a draft's attachments) to `inbox/<message id>/`, and when the message is sent along they are stored with
the conversation like files sent with a message (below); a message that is dismissed or replaced takes its folder
with it. Written by `src/server/inbox.ts` only, one write at a time and atomically (through `inbox.yml.tmp`).

Claude's transcripts are not here. Claude Code keeps them itself in `~/.claude/projects/`; a conversation only
records its session id. What the workspace's folder does hold is a readable log of each Claude conversation, one
self-contained HTML file that is written again from the transcript after every turn (see
[conversations.md](conversations.md)).

## config.yml

Read once at startup. All settings are optional.

```yaml
port: 7775            # also: --port, or the environment variable HOOIVORK_PORT
host: 127.0.0.1       # see "Access control" in architecture.md before changing this
plugins:              # only until plugins.yml exists: the plugins to enable, with their settings. See plugins.md
  webhare:
    command: [/path/to/runkit, "@myserver", wh]
```

## models.json

The context window Claude Code last reported for each model it ran (in the `modelUsage` of a turn's result), by model
id without what Claude Code adds to it (eg. `[1m]`). The context meter uses it for a conversation that hasn't reported
a window of its own yet (see "Context and prompt cache" in [conversations.md](conversations.md)). Only the backend
writes it; deleting it only makes the meter fall back to the table in `src/server/models.ts` until the next turn.

```json
{ "contextWindows": { "claude-haiku-4-5-20251001": 200000, "claude-opus-5-5": 1000000 } }
```

## settings.yml

The global settings, changed with the Settings button in the UI. The backend writes this file (atomically, through
`updateSettings` in `src/server/settings.ts`) and every change applies right away. What the settings do is in
[settings.md](settings.md).

```yaml
sendKey: mod-enter    # or enter
listeners:            # extra addresses to listen on, see "Remote access" in settings.md
  - { host: 127.0.0.2, port: 7800 }
keepAwake: true       # keep this computer awake while devices are paired, see "Remote access" in settings.md
accounts:             # Claude accounts next to the default one, see "Accounts" in settings.md
  - { id: 4f1c0a9b2e7d, title: WebHare BV, configDir: ~/.claude-webhare }
```

## plugins.yml

Which plugins are enabled and their settings, changed on the Plugins page of the Settings dialog and the plugins'
own pages (see [plugins.md](plugins.md)). The backend writes this file (atomically, through `updatePlugin` in
`src/server/plugins.ts`) and every change applies right away. A plugin's settings stay when it is disabled.

```yaml
webhare:
  enabled: true
  settings:
    command: [/path/to/runkit, "@myserver", wh]
vscode:
  enabled: false
  settings: {}
```

## workspaces.yml

`workspaces.yml` lists the workspaces. Their conversations are in their own
folders, so an update only rewrites the files it changes, and switching workspaces doesn't mean reading everything.

```yaml
workspaces:
  - id: 11d81239-3bb8-4659-a89d-fe5d7328843d   # random UUID, also the name of the workspace's folder
    title: Fix the frobnicator
    started: 2026-11-27T10:40:37.852Z   # workspace created
    updated: 2026-11-27T10:40:50.397Z   # last change made through Hooivork (workspace or its conversations)
    archived: 2026-11-30T21:15:00.000Z  # optional: when it was archived (read-only, hidden), see "Archiving workspaces" in ui.md
    folders:                            # where it works, see "Workspaces" in ui.md. The first is the primary folder
      - { type: folder, value: ~/projects/hooivork }
      - { type: webhare:module, value: dev }   # or another type from a plugin
    account: 4f1c0a9b2e7d               # optional: the Claude account of its new conversations (not set: the default
                                        # account), see "Accounts" in settings.md
    position: 3                         # optional: its place in the list once you dragged the workspaces into an order
                                        # of your own, lower first (see "Lists" in ui.md and src/server/order.ts)
```

`workspaces/<workspace id>/conversations.yml`, the workspace's conversations:

```yaml
conversations:
  - id: 28e9e2cd1569                # our own id, known before Claude assigns a session id
    sessionId: b44b4ce4-5336-...    # Claude session id (resume, claude --resume <sessionId>)
    name: "Fix the frobnicator #1"
    prompt: ...                     # the first prompt
    started: 2026-11-27T10:40:42.958Z
    lastMessage: 2026-11-27T11:02:10.311Z # optional: you sent a message or a turn ended. Missing for
                                    # older conversations: `started` counts instead
    startFolder: /Users/.../x       # where we started it
    cwd: /Users/.../x               # where its Claude session started (and keeps its transcript), as reported by Claude
    claudeConfigDir: /Users/.../.claude-webhare  # optional: the configuration folder of its account when it
                                    # started (not set: the default account). Its transcript is there
    permissionMode: auto            # optional, otherwise the user's Claude Code settings decide
    model: haiku                    # optional
    contextWindow: 1000000          # optional: its model's context window, as Claude Code last reported it
    unread: true                    # optional: a turn ended while nobody was looking at it
    question: Which config file     # optional: what Claude wants after its last turn
    turnState: working              # optional: working, input or error, see "Resume" in conversations.md
    resumeIgnored: true             # optional: you chose Ignore when asked to resume its cut off turn
    dismissed: true                 # optional: you dismissed what it wanted, until the next turn
    archived: 2026-11-30T21:15:00.000Z  # optional: when it was archived (read-only, hidden), see ui.md
    position: 2                     # optional: its place in the workspace's conversation list once you put that in
                                    # an order of your own (see "Lists" in ui.md). Dropped when it moves to another workspace
    workLocations:                  # optional: git checkouts Claude listed, see "Work locations" in ui.md
      - path: /Users/.../hooivork-wt  # the checkout's top folder
        branch: feature/temporary   # "" when detached
        added: 2026-11-27T11:30:00.000Z
    blockers:                       # optional: what it waits for, see "Blockers" in conversations.md
      - id: 4f1c0a9b2e7d            # random hex, also the name of its history folder
        summary: wait for #3298     # a few words, shown in the status
        kind: check                 # check, or time (resolved at nextCheck, without a check)
        checkPrompt: Look at https://...   # the self-contained instructions of the check ("" for time)
        state: active               # proposed, active, resolved or stopped
        created: 2026-12-02T10:00:00.000Z
        nextCheck: 2026-12-02T10:40:00.000Z
        interval: 40                # minutes until the check after the next one (doubles up to maxInterval)
        firstInterval: 10           # the interval it started with (and starts with again when resumed)
        maxInterval: 240
        checks: 3                   # all checks, and those since it was accepted or last resumed
        checksSinceStart: 3
        tokens: { input: 31200, output: 912, cacheRead: 18000, cacheCreation: 4100 }  # all checks together
        costUsd: 0.0213
        lastCheck: 2026-12-02T10:20:00.000Z  # optional, with lastOutcome (resolved, blocked, unknown, error)
        lastOutcome: blocked
        lastFinding: No reply yet.  # what the last check found
        ended: ...                  # optional: when it was resolved or stopped
        handled: ...                # optional: when you continued or dismissed it; then it's only history
    leftForUser:                    # optional: the steps Claude left for you, see "Left for you" in conversations.md
      - id: 9a3e51c07b22            # random hex
        text: Store the API token in 1Password   # one line, at most 200 characters
        added: 2026-12-02T10:00:00.000Z
        outcome: done               # optional: done (you did it) or dismissed (you won't). Not set: it is open
        handled: 2026-12-02T11:00:00.000Z  # optional: when you did that
        told: done                  # optional: what Claude was last told you did with it (done, dismissed), or
                                    # unknown (tell it again). Not set: nothing, to Claude it is open
    summaryResumes:                 # optional: each /resume-after-summary, see "Resuming after a summary" in conversations.md
      - at: 2026-12-04T09:12:00.000Z
        sessionId: 7c1d02aa-91f3-...  # the Claude session that was summarized (sessionId above: the one after it)
        before: { responses: 212, input: 4100, output: 96000, cacheRead: 31000000, cacheWrite: 820000, costUsd: 24.31 }
                                    # what the whole conversation had used until then (estimated; unpricedModels:
                                    # the models that aren't in the cost)
        model: claude-haiku-5-5     # the model that wrote the summary
        summary: { responses: 1, input: 88000, output: 1900, cacheRead: 0, cacheWrite: 0, costUsd: 0.0098 }
```

Older versions of the file are converted when they are read:

- Until December 2026 the file held everything, under `tasks` (each with its `conversations`). A file
  with `tasks` is read that way; when the backend first writes it, it writes the conversations to the
  workspaces' folders first, then copies the old file to `workspaces.yml.pre-split` (unless that file already exists) and
  writes the new one. A workspace whose id isn't a UUID (it can't have a folder) keeps its conversations in
  `workspaces.yml`.

- Workspaces (then called tasks) used to pick one of a list of shared `workspaces:` (`workspace: <its id>`). Each
  gets a copy of the folders of its shared workspace; one whose shared workspace is gone gets no folders (and shows
  that it has none until you add one). The shared workspaces' titles and the ones no workspace used are dropped.
- Before that, workspaces had a single working folder (`workFolder`). It becomes the workspace's only folder.
- Before the backend first writes such a file, it copies it to `workspaces.yml.pre-merge` (unless that file already
  exists), so nothing is lost if you want to go back.
- Workspaces used to have the URL of a pull request (`pr`). It is dropped (without a backup) the next time the file is written.
- Hooivork used to have terminals (bash shells in the browser), stored among the conversations with `type: terminal`.
  They are dropped when `conversations.yml` is read (and so from the file the next time it is written), along with
  `type` itself, and the backend deletes their logs (`workspaces/<workspace id>/terminals/`) when it starts.
- Until January 2027 workspaces had a todo list, in `workspaces/<workspace id>/todos.yml` (before the split: `todos` in the
  workspace). The backend deletes those files when it starts, without a backup, and drops `todos` from `workspaces.yml`.

- A working folder is stored as a type and a value, and resolved to a path when a conversation starts.
  So `webhare:module` keeps working when the module moves. The types are described in [plugins.md](plugins.md).
- `updated` changes when you edit the workspace (its title or folders), start or remove a conversation, or send a message. Claude's own
  activity inside a turn doesn't change it.
- The files are written by `updateState` in `src/server/state.ts` only: updates run one at a time, only the files
  whose content changed are written, and each is replaced atomically (written to `<name>.tmp`, then renamed). The
  files in the workspaces' folders are written before `workspaces.yml`, and a conversation that moves to another workspace is
  written to that workspace first: a crash in between leaves it in both rather than in neither.
- Making the YAML of hundreds of conversations takes tens of milliseconds, in which the backend does nothing else. So
  `stringifyConversations` keeps the text of each conversation, and only makes it again for the ones that changed.
- The backend keeps the state in memory: it reads the files once, and every read gets its own copy of what it has.
  It only reads them again when `workspaces.yml` was changed by someone else (another inode, size or modification
  time). Changes to `conversations.yml` by anyone else aren't noticed. The backend is the only
  writer; don't edit the files while it runs, your change can be overwritten (or ignored) by it.
- Ids end up in paths and arrive from the browser, so `config.ts` checks their format wherever a path is made.
