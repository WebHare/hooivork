# Settings

The **Settings** button in the toolbar opens the global settings. They apply to every workspace and conversation, and
to every browser: they're stored by the backend, not in the browser.

## The dialog

The dialog works like macOS Settings:

- A sidebar on the left lists its pages; clicking one shows it on the right. It opens on **General**, or with
  `/mcp` on MCP servers.
  - **General**: the send key, collapsing tool calls, showing Claude's thinking, the editor, the model and
    permission mode for new conversations, and whether this browser shows notifications.
  - **Accounts**: the Claude accounts, see "Accounts" below.
  - **MCP servers**: those of the selected conversation, to sign in to, disable, etc. Unlike the other pages, not a
    setting of Hooivork. See "MCP servers" in [conversations.md](conversations.md).
  - **Blockers**: how blockers are checked, see below.
  - **Plugins**: enable or disable each plugin, see [plugins.md](plugins.md).
  - **Remote access**: the extra addresses the backend listens on and the devices paired through them, see below.
  - **Macros**: the prompts `hooivork run` starts a conversation with, see below.
  - Below that a page for each enabled plugin that has settings (eg. **WebHare**), built from what the plugin
    describes. When the plugin is disabled (here or in another browser) while its page is shown, the dialog goes
    back to General.
  - **About**, last: see below.
- Every change applies (and is stored) right away. There is no OK or Cancel: the ✕ button or Esc just closes the
  dialog. When storing a change fails, the page shows the error.

## About

The About page shows Hooivork's version, the version of Node.js, the data folder and when the backend started, and
has the **Restart backend** button:

- Below the button it says what a restart would interrupt now (the conversations still working), kept up to date
  like the dialog for Claude's request (see "Restarting the backend" in [architecture.md](architecture.md)).
- It asks for confirmation first: a restart cuts off running Claude turns (their conversations can be continued),
  in every browser. It asks in the same modal dialog **Restart Hooivork?** as the `/restart` command (see "The /restart command" in [architecture.md](architecture.md)),
  which repeats what it would interrupt; it asks also when nothing is working.
- Then it asks the backend to restart (see "Restarting the backend" in [architecture.md](architecture.md)), shows
  "Restarting…" and waits until the backend answers again with a different start time: then it says the backend
  has restarted, and shows the new start time. When that takes over a minute, or the backend refuses, it shows an
  error. The rest of the UI reconnects by itself, as after any restart.
- When the backend wasn't started by the launcher (eg. `node src/server/main.ts`), it can't restart itself: the
  button is disabled, with a hint to restart it by hand.

## Storage

- They're stored in `~/.hooivork/settings.yml` (see [storage.md](storage.md)). The backend writes this file; unlike
  `config.yml`, you don't edit it yourself.
- A change applies right away, without a restart. The backend pushes the new settings to every connected browser
  (the `settings` WebSocket message), so other open browser tabs switch along.
- A setting that is missing from the file, or has an unknown value, has its default. The UI also uses the default
  for a setting the backend doesn't send (a backend that is older than the UI, eg. not restarted after an update). Saving an invalid value is
  refused with an error.

The dialog also has one setting that is kept per browser instead: whether this browser shows desktop
notifications, see [notifications.md](notifications.md).

The plugins and their settings are stored separately, in `~/.hooivork/plugins.yml`, see [plugins.md](plugins.md).

The types and defaults are in `src/shared/settings.ts`, the storage in `src/server/settings.ts`, the dialog in
`src/client/components/SettingsDialog.tsx`.

## Sending a message (`sendKey`)

Which key sends what you typed in the message box below a Claude conversation:

| Value | Sends | New line |
|---|---|---|
| `mod-enter` (default) | ⌘Enter (Ctrl+Enter on other systems; both work everywhere) | Enter |
| `enter` | Enter | Shift+Enter |

- The message box's placeholder tells which key sends, eg. "Message Claude… (Enter to send)".
- With `enter`, Enter together with ⌘, Ctrl or Alt doesn't send either.
- Enter that confirms a word in an input method (eg. for Japanese) never sends.
- When the message can't be sent (eg. Claude is still working on a turn), the send key does nothing; with `enter` it
  doesn't add a new line either.
- The Send button always sends.

## Open in editor (`editor`)

The editor that **Open in editor** (and Cmd/Ctrl+click on a file link in the chat) opens a file in, see "File
references" in [ui.md](ui.md). Plugins add the editors (see "Editors" in [plugins.md](plugins.md)), eg. the VS Code
plugin VS Code and the Nova plugin Nova. The setting stores the editor's id, `<plugin>:<id>` (eg. `vscode:vscode`).

- With more than one editor (of the enabled plugins), the General page lets you choose one of them. With one it just
  says which editor files open in, without a choice. With none it says there is no editor; Open in editor is then
  not available in the chat.
- The editor is the one of the setting if its plugin is enabled, otherwise the first editor (in the order of the
  plugins). So disabling a plugin keeps the choice for when you enable it again. Empty (the default): the first
  editor.
- A value that isn't of the form `<plugin>:<id>` is refused. The values from before plugins added the editors,
  `vscode` and `nova`, are read as `vscode:vscode` and `nova:nova`.
- In the VS Code extension the file always opens in that VS Code window, whatever this setting says.
- The href of a file link in the rendered chat stays VS Code's URL: it is only used where the UI doesn't handle the
  click (eg. the chat log), and the rendered HTML isn't redone when the setting or the plugins change.

## New conversations (`newConversationModel`, `newConversationPermissionMode`)

The model and permission mode a new conversation starts with (see "Starting a conversation" in
[conversations.md](conversations.md)), under **New conversations** on the General page.

| Value | Effect |
|---|---|
| `last` (default, **Last used**) | The last choice in the footer pulldown while no conversation (or a draft) was selected, remembered per browser. This is how it worked before the setting existed |
| `""` (**(default model)**, **(default mode)**) | Claude Code's own default |
| a model (`fable`, `opus`, …) or permission mode (`auto`, `plan`, …) | Always that one |

- With any value but `last`, a choice in the footer pulldown only applies to the next conversation you start;
  then the pulldown shows the setting again. So choosing an expensive model for one conversation doesn't stick.
- The two settings are independent: eg. a fixed model with the last used permission mode.
- A value that isn't `last`, `""` or one of the choices of the footer pulldown is refused (and read from the file
  as `last`).

## Blockers (`blockerMaxChecks`, `blockerMaxInterval`, `blockerModel`, `blockerTools`)

How the blockers of conversations are checked (see "Blockers" in [conversations.md](conversations.md)), on the
**Blockers** page of the dialog.

| Setting | Default | Effect |
|---|---|---|
| `blockerMaxChecks` | 50 | A blocker stops after this many checks since it was accepted or last resumed (1 to 1000). Check now counts too. It is also how many checks of a blocker keep their full history: older files are deleted, the totals of the blocker keep counting them |
| `blockerMaxInterval` | 240 | The longest time between two checks, in minutes (5 to 10080, a week): the backoff stops growing there. Also the default and the maximum for the longest interval that Claude gives a blocker. A lower value applies to the intervals scheduled from then on |
| `blockerModel` | `haiku` | The model of the checks: `haiku`, `sonnet` or `opus` |
| `blockerTools` | none | The MCP tools a check may use that their server doesn't mark read-only, by their full name (`mcp__<server>__<tool>`). Read-only MCP tools, the built-in tools that read and the shell commands that only read are always allowed; all other tools are refused, whatever the Claude Code settings allow |

- The numbers are saved when the field loses the focus or on Enter; a value outside the range is refused with an
  error.
- **Tools for the checks** lists the MCP servers of your Claude Code settings (it starts them, which takes some
  seconds when the page opens; **Refresh** asks again), with how many of their tools are read-only and always
  allowed (their names below the checkboxes), and a checkbox for each other tool, marked may change or destructive
  as its server says. A server is collapsed unless one of its tools is ticked or the filter matches. **Allow none of
  the others** unticks all of a server's tools. A ticked tool that isn't offered now (a server that didn't connect,
  or one from a project's `.mcp.json`), or that its server marks read-only by now, is listed below them, so you can
  untick it. A change is saved right away; conversations that are running tell Claude about it from their next
  Claude Code process on, the checks right away.
- With the defaults and an interval of 10 minutes, a blocker is checked after 10, 20, 40, 80 and 160 minutes and
  then every 4 hours: it reaches 50 checks after about 8 days.

## Collapsing tool calls (`collapseToolCalls`)

Whether a run of 2 or more consecutive tool calls in a chat is shown as one line with a summary that you can expand,
eg. "Read 3 files, ran 2 commands" (see "Showing it" in [conversations.md](conversations.md)).

| Value | Effect |
|---|---|
| `true` (default) | Runs of tool calls are collapsed into one line |
| `false` | Every tool call is a line of its own |

- It's the checkbox under **Chat** on the General page.
- Open chats switch right away. A conversation's log follows the setting the next time it's written (at the end
  of its next turn).
- With either value, each tool call's own result can be expanded.


## Showing Claude's thinking (`showThinking`)

Whether the chat shows Claude's thinking, as a line you can expand (see "Thinking" under "Showing it" in
[conversations.md](conversations.md)).

| Value | Effect |
|---|---|
| `true` (default) | Conversations ask Claude Code for a summary of each thinking block, and the chat shows them |
| `false` | Thinking isn't shown, and Claude Code isn't asked for summaries of it |

- It's the second checkbox under **Chat** on the General page, with a hint that it applies from a conversation's
  next turn on, and that earlier turns mostly have nothing to show.
- Open chats (and a blocker check's view) show or hide the thinking they have right away. Asking for the
  summaries starts with a conversation's next turn. A conversation's log follows the setting the next time it's
  written.

## Suggesting the next prompt (`promptSuggestions`)

Whether the message box suggests what you'll send next, as its placeholder (see "Suggested next prompt" in
[conversations.md](conversations.md)).

| Value | Effect |
|---|---|
| `true` (default) | Conversations ask Claude Code for a suggestion after each turn, and start it with `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=true` so its own back-offs don't hold them back. Not if you turned them off in Claude Code itself: with that variable, or `promptSuggestionEnabled: false` in the account's `settings.json` |
| `false` | Conversations don't ask Claude Code for suggestions |

- It's the third checkbox under **Chat** on the General page, with a hint that it applies from a conversation's
  next turn on.
- It applies when a conversation starts Claude Code: from its next turn on, not to a turn that is running or that
  background tasks keep going. A suggestion that is already shown stays until the next turn.

## Claude's task list (`claudeTasks`)

Whether Claude may keep a task list of its own work in a conversation, which Hooivork shows above the message box
(see "Claude's task list" in [conversations.md](conversations.md)). It is Claude's progress, to read; the steps that
are yours to do ("Left for you") don't depend on it.

| Value | Effect |
|---|---|
| `false` (default) | Claude Code is started without its task tools: `TaskCreate`, `TaskGet`, `TaskList`, `TaskUpdate` and `TodoWrite` are disallowed, and `CLAUDE_CODE_ENABLE_TODO_TOOLS` isn't passed on, also not when the environment that started Hooivork has it |
| `true` | Claude Code is started with `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`, so Claude has the task tools, and the conversation shows a bar "Tasks 3/7" while Claude has tasks |

- It's the fourth checkbox under **Chat** on the General page: "Let Claude keep a task list of its own work, shown
  above the message box", with a hint that it is Claude's progress to read, that it applies from a conversation's
  next turn on, and that the steps that are yours are under "Left for you".
- It applies when a conversation starts Claude Code: from its next turn on, not to a turn that is running or that
  background tasks keep going.
- Turning it off doesn't hide a list a conversation already has: the bar follows the transcript. Claude just can't
  change it anymore.

## Accounts (`accounts`)

Hooivork can work with more than one Claude account, eg. one of your employer and a personal one. Each account is
a Claude Code **configuration folder** (`CLAUDE_CONFIG_DIR`): it has its own login, settings, skills, plugins, MCP
servers and transcripts (the conversation history). The accounts are on the **Accounts** page of the dialog; a
workspace chooses one in its properties (see "Workspaces" in [ui.md](ui.md)).

```yaml
accounts:
  - { id: 4f1c0a9b2e7d, title: WebHare BV, configDir: ~/.claude-webhare }
```

- **The default account** is the configuration folder Hooivork itself was started with: `CLAUDE_CONFIG_DIR` of
  the shell that started it, or Claude Code's own default `~/.claude`. It isn't stored, is always first in the list,
  and can't be changed or removed. Without other accounts nothing changes: no account selector, no account in the
  usage meter.
- **An account** has a random id, a title (at most 60 characters) and a folder: an absolute path or one starting
  with `~/`. A folder may belong to one account only, and not be the default account's. **Add** creates the folder
  if it doesn't exist (only you may read it). It starts empty: copy `settings.json`, skills and the like into it if
  the account should have them too. A new folder isn't logged in yet.
- **The list** shows each account's title and folder, whether Claude Code is logged in with it (as who, and the
  plan: `claude auth status`, asked for each account when the page opens and whenever the browser window gets the
  focus again), how many workspaces use it, and for a logged-in account its session and weekly usage (two small bars
  with their percentages, see [usage.md](usage.md)).
- **Log in…** (for an account that isn't logged in) opens macOS Terminal running `claude auth login` with the
  account's folder. Where that isn't possible, the page shows the command to run yourself.
- **Edit** changes an account's title and folder in place. Workspaces that use it start their new conversations
  with the new folder; their conversations stay with the old one.
- **Remove** is only possible while no workspace uses the account: choose another account for them first. It
  doesn't remove the folder, and the conversations of the account stay with it (they keep working, see below).
- The accounts can only be changed through these actions (`addAccount`, `updateAccount`, `removeAccount`), not
  with `updateSettings`, which checks nothing of this.

What runs with an account:

- **A workspace's account** (`account` of the workspace in `workspaces.yml`, not set for the default account) is
  the one its new conversations start with (also those a macro starts). Changing it applies to new
  conversations.
- **A conversation stays with the folder it started with** (`claudeConfigDir` in the workspace's
  `conversations.yml`, not set for the default account), as its transcript is there: also when its workspace
  switches to another account, when the conversation moves to another workspace, or when the account is removed or
  gets another folder. A fork stays with it too. Everything done for a conversation uses its folder: its turns,
  Claude Code's title for it, the check whether its final message is a question, `/resume-after-summary`, the
  checks of its blockers, the commands and skills of its message box, its MCP servers in the settings and
  signing in to one there (Claude Code keeps the credentials in the account's folder), and reading its transcript (and the diffs of its edits) for the chat. Without
  a conversation, the MCP servers page uses the workspace's account.
- The SDK's functions that read transcripts take no folder: they read `process.env.CLAUDE_CONFIG_DIR`. So
  `accounts.ts` sets it while they run (`inConfigDir`): reads for the same folder run together, a read for another
  folder waits until they're done. Claude Code itself always gets the folder in its own environment
  (`getClaudeEnv`).
- What doesn't follow the account: the MCP tools offered for blocker checks (Settings > Blockers) are those of the
  default account, and the welcome page checks the default account's login.


## Remote access (`listeners`, `keepAwake`, and the paired devices)

The **Remote access** page of the dialog is for using Hooivork from another device, eg. your phone: Hooivork listens
on an address the device can reach, and the device is **paired** by scanning a QR code. How pairing works and what it
guarantees is in "Paired devices" in [architecture.md](architecture.md). What the UI looks like on a phone is in "On
a phone" in [ui.md](ui.md).

Hooivork doesn't bring the network: you do, eg. a VPN (Tailscale, WireGuard, ZeroTier) that both this computer and
the device are on. The page starts with a warning that whoever can reach an address and gets paired (or has the
access token) gets a shell as you, over plain http: only add addresses on networks you trust.

### Paired devices

- The page lists the paired devices, the one seen last first: what each said it is when it paired (eg. "iPhone
  (Safari)"), how long ago it was last seen and from which address. The list is kept up to date, also when a device
  is paired or revoked in another browser.
- **Revoke** takes one device's access away, **Revoke all** (shown with more than one device) that of all of them,
  each after a confirmation. The device is disconnected right away and has to be paired again.
- **Add device…** shows a QR code, in the page. The QR code holds the address of the pairing page with a pairing
  code that works once, for 2 minutes: `http://<address>/pair#<code>`.
  - The address is one that Hooivork listens on and that isn't only reachable from this computer (not a loopback
    address). With several of them, a select above the QR code chooses which one; with none, the button is
    disabled and a hint says to add an address first.
  - When the device scanned the code, the page says that the device shows a number, and the dialog with that number,
    Allow and Deny appears on top (in every local browser).
  - Once the device is paired, the QR code closes and the device is in the list.
  - When the code expired, or was used without a device getting paired (denied, or not answered in time), the page
    says so and **New code** makes another. **Done** closes it. A code that isn't shown anymore stops working.
- On a paired device itself, Add device is disabled, with a hint that devices can only be added on the computer that
  Hooivork runs on.
- The QR code is made in the browser (`qrcode-generator`), always black on white. Nothing about it leaves this
  computer.

### Keeping the computer awake (`keepAwake`)

A device elsewhere can't wake this computer up, so a computer that fell asleep is out of reach until someone opens
it. With **Keep this computer awake while devices are paired** (on by default) Hooivork keeps it from going to sleep
by itself.

```yaml
keepAwake: false
```

- Only while at least one device is paired: without paired devices nothing changes about when the computer sleeps.
  It starts when the first device is paired and stops when the last one is revoked, when the setting is turned off,
  and when the backend stops (also when that was killed).
- Only sleeping by itself (idle) is prevented. The display may still turn off, and closing a laptop's lid or choosing
  Sleep still puts it to sleep.
- On macOS this is `caffeinate -i`, on Linux `systemd-inhibit --what=idle`: a command that runs for as long as the
  computer must stay awake and ends with the backend. On other systems the checkbox is disabled, with "Not available
  on this system."
- Below the checkbox the page says whether the computer is being kept awake now, that it isn't because no device is
  paired, or why it failed (eg. the command is missing).
- The code is in `src/server/keepawake.ts`; `main.ts` applies it at startup and whenever the setting or the paired
  devices change.

### Addresses (`listeners`)

Extra addresses the backend listens on, next to the one of `config.yml` (`host` and `port`, or `--port`).

```yaml
listeners:
  - { host: 100.64.1.2, port: 7775 }
  - { host: arnold-mac.example.ts.net, port: 7775 }
```

- Each one is a host name or IP address and a port. A host name must resolve to an address of this machine.
  The host is stored in lower case, an IPv6 address without brackets.
- **Add an address** offers this computer's own addresses that Hooivork doesn't listen on yet, each with an **Add**
  button: its IPv4 addresses that another device could reach (not loopback or link-local), on the port of the main
  address, VPNs first. Each says whether it looks like a VPN's ("This computer on a VPN (utun4)", judged by the name
  of the network interface) or is on the local network, which adds "not encrypted". Nothing is listened on until
  you choose Add. Below them, any host name or address and port can be typed.
- Every listener serves the same as the main address, behind the same access control (see "Access control" in
  [architecture.md](architecture.md)): requests need a paired device's session or the access token, and the `Host`
  header (and an `Origin`) must be one of the addresses Hooivork listens on. With the access token you log in on an
  address without pairing, by opening the URL printed at startup with that address instead.
- The wildcard addresses (`0.0.0.0`, `::`) are refused: a browser never sends them as the `Host`, so every request
  would be refused anyway. Invalid entries and doubles are refused when saving, and left out when read from the file.
- A change applies right away, without a restart: a new listener starts listening; a removed one stops, and its
  connections (also the WebSockets of browsers connected through it) are cut off, and its `Host` header is no longer
  accepted. Removing an address doesn't revoke the devices paired through it.
- The page lists the main address (not editable here) and each listener with its state: listening, or failed with
  the reason (eg. the address is in use, or isn't one of this machine's). **Try again** retries the failed ones, eg.
  once the VPN is up; a failed one is also retried whenever the listeners change. It's also tried at every start of
  the backend.
- Adding an address that Hooivork already listens on (also the main one) is refused with an error.
- A listener that isn't a loopback address says it's reachable from the network.
- The listeners are applied in `src/server/listeners.ts` (which also finds this computer's addresses), the validation
  is in `src/shared/settings.ts`, the page is `src/client/components/RemoteAccessSettings.tsx`.

## Macros (`macros`)

A macro is a named prompt that starts a new conversation in a workspace, from a terminal:
`hooivork run <macro> [text]` (see "The command line" in [architecture.md](architecture.md) for its options). The
macros are global, on the **Macros** page of the dialog; each belongs to one workspace.

Each macro has:

| Property | What it is |
|---|---|
| `name` | What you type after `hooivork run`: letters, digits, `-` and `_`, starting with a letter or digit, at most 64 characters. Unique, and found, case-insensitively |
| `workspaceId` | The workspace the conversation starts in |
| `prompt` | The first message of the conversation, a template (see below) |

**The template.** `{{text}}` (spaces inside the braces are allowed, `{{ text }}`) is replaced by the text given to
`hooivork run`, or by nothing when none is given. It is replaced once: what the text itself contains (eg. another
`{{text}}`) stays as it is. A macro whose prompt has no `{{text}}` doesn't take a text: giving it one is an error,
as the text would get lost. `{{text}}` is the only parameter; a prompt that uses another one (eg. `{{file}}`) can't
be saved, so a typo shows when you save the macro rather than when you run it.

**Running a macro** (the API call `runMacro`, which `hooivork run` uses):

- It looks the macro up by name and fills in the template. An unknown name is an error that lists the macros there
  are; so is a macro whose workspace no longer exists.
- It starts a conversation in the workspace right away, like sending a first message: in the workspace's primary
  folder, with the model and permission mode of "New conversations" above. When those are **Last used**, which
  is remembered per browser, it gets Claude Code's defaults.
- A title (`--title`) becomes the conversation's name, as if you had typed it in its settings: Claude doesn't
  replace it. Without one Claude names it, as usual.
- With `--draft` it doesn't start anything: it adds the prompt as a draft for a new conversation in the workspace,
  for you to look at and send (see "Drafts" in [ui.md](ui.md)). A title becomes the draft's title.
- It returns the link to the conversation or draft (see "Links to conversations" in [ui.md](ui.md)).

**The page** lists the macros: each with its name, its workspace (or that it no longer exists) and the start of its
prompt, with Edit and Remove (which asks first). **Add a macro…** (or Edit) shows a form with the name, a choice of
the workspaces and the prompt, and the command line that runs it. Saving checks the macro as described above and
shows what is wrong; the list is stored right away, like every setting.

The validation and the template are in `src/shared/macros.ts` (used by the page and the backend); `runMacro` is in
`src/server/api.ts`. A macro that is invalid in `settings.yml` (eg. edited by hand) is left out.
