# Plugins

The core of Hooivork knows nothing about the environment you work in, or the tools you use with it. A plugin adds
that knowledge. Plugins are optional: without any, Hooivork works with plain folders.

## Enabling plugins

The **Plugins** page of the Settings dialog (see [settings.md](settings.md)) lists every plugin that exists, with a
checkbox to enable it and a line on what it adds.

- Enabling or disabling a plugin applies right away, without a restart, and in every open browser: the folder
  types, the workspace menu and the Settings dialog follow.
- An enabled plugin that has settings or settings actions gets a page of its own in the Settings dialog, titled
  after the plugin (eg. **WebHare**), below Plugins. Disabling the plugin hides the page; its settings are kept for when you enable it
  again. A field is saved when it loses the focus or on Enter, and applies right away. An empty field removes the
  setting, so the plugin uses its default (shown as the field's placeholder).
- A plugin that can't be created with its settings (eg. an invalid command) shows the error on the Plugins page and
  on its own page. It then adds nothing, as if it were disabled.
- What is enabled and the settings are stored in `~/.hooivork/plugins.yml` (see [storage.md](storage.md)).
  Plugins used to be configured under `plugins` in `config.yml`: as long as `plugins.yml` doesn't exist, those
  are the enabled plugins with their settings. The first change in the Settings dialog writes `plugins.yml`, and
  from then on `config.yml`'s `plugins` is ignored.

## What a plugin can do

- Add **working folder types**, see below.
- Add **workspace actions**: items in the context menu of every workspace, eg. "Open in VS Code", see below.
- Describe its **settings**, from which its page in the Settings dialog is built.
- Add **settings actions**: buttons on its page in the Settings dialog, eg. "Reinstall the extension in VS Code".
- Add **editors** that files are opened in from the chat (Open in editor), eg. VS Code, see below.
- **Follow changes to workspaces**, see below.

A plugin needs no code in the browser: the UI is built from these descriptions.

### Working folder types

Ways to point at a folder other than by its path. They can be used for the folders of a workspace (see
"Workspaces" in [ui.md](ui.md)). A type
(`WorkFolderType` in `src/server/plugins.ts`) has:

| Member | Purpose |
|---|---|
| `type` | Stored in `workspaces.yml` as the `type` of a workspace folder. Prefixed with the plugin's name, eg. `webhare:module` |
| `title` | The label of the type when choosing a folder |
| `input` | How the dialog asks for the value: `none`, `text` or `select` |
| `valueTitle` | The label of the value |
| `getOptions()` | The choices for `select` |
| `resolve(value)` | The absolute path. Called when a conversation starts, and to show the path |
| `describe(value)` | Short text for the folder, eg. in the Folder column of the workspace list. Must not be slow |
| `group` | Optional `{ id, title }`: the type is one of the choices of a group, which the folder picker shows as a radio button with a heading (`title`), and the choices of the group as radio buttons below it. Without a group, the type is a radio button of its own |
| `prepare(value)` | Optional. Called once, when a workspace stores a folder of this type that it didn't have yet (not for the folders it already has), eg. to create what the folder points at. Throws to refuse the folder: then nothing is stored |

The core has one type itself: `folder`, whose value is the path (`~` is the home folder).

A workspace folder whose type isn't available (its plugin was disabled) stays in the workspace, shown as its raw type
and value with an error. If it is the primary folder, starting a conversation fails with that error until
the plugin is enabled again or another folder is made primary; a secondary one is left out of Claude's folders.

### Workspace actions

An action (`WorkspaceAction`) has an `id` (unique within the plugin, the UI knows it as `<plugin>:<id>`), a `title`
(the menu item), `run(context)` and optionally `toolbar` and `local`. The items of all enabled plugins are in the workspace's
context menu, before Properties…, in the order of the plugins. With `toolbar: true` the action
is also a button in the toolbar, while a workspace is selected. Choosing one runs it in the backend; an error it
throws is shown in the UI's error bar.

With `local: true` the action does something on the screen of the computer Hooivork runs on, eg. it opens a program
there (Open in VS Code). Such an action is only offered, in the menu and the toolbar, in a browser on that computer:
one that reached Hooivork on a loopback address (`localhost`, `127.…`, `::1`; `src/client/local.ts`). On another
device, eg. a paired phone, it is left out: nobody would see what it does. That is only about what is offered: the
API doesn't refuse it.

`context` has the workspace's id and title, its folders as absolute paths (the primary folder first; folders that
can't be resolved are left out, as are duplicates), and `dataDir`: a folder of the plugin's own in the workspace's
folder, `workspaces/<workspace id>/<plugin name>/`, created before the action runs and deleted with the workspace.

### Settings

A plugin module exports `settingFields`, the fields of its settings page (`PluginSettingField`):

| Member | Purpose |
|---|---|
| `key` | The key in the plugin's settings |
| `title` | The field's label |
| `type` | `text` (a string), `command` (an array of strings: a command and its arguments, edited as one line in which an argument with spaces goes in quotes), `checkbox` (a boolean, with `title` as the checkbox's label) or `yaml` (a YAML document in a box of several lines, stored as its text; see below) |
| `default` | `checkbox`: whether it is checked while the setting isn't stored |
| `placeholder`, `hint` | Shown in and below the field, eg. the default |

A `yaml` field is saved when it loses the focus, and only while it is valid YAML that is a mapping (eg. `editor.tabSize: 2`,
one setting per line): otherwise the field warns and keeps the text, and nothing is saved. The plugin still has to
check what it gets, since `plugins.yml` can be edited by hand.

The settings arrive in `createPlugin(settings)`. A plugin must handle missing or wrongly typed settings itself
(using its default), and throw if they're unusable.

### Settings actions

A settings action (`SettingsAction`) is a button below the fields of the plugin's settings page. It has an `id`
(unique within the plugin, the UI knows it as `<plugin>:<id>`), a `title` (the button's label), an optional `hint`
(shown below the button) and `run()`, which returns a message. Like workspace actions they are part of the created
`Plugin`, so they exist only while the plugin is enabled and use its current settings.

- Clicking the button runs the action in the backend (the API call `runSettingsAction`). While it runs, the button
  is disabled and its label ends in "…".
- When it's done, the message it returned is shown below the button; when it fails, its error (in red). The result
  stays until the button is clicked again or the page is left.

### Editors

An editor (`FileEditor`) is one that Open in editor in the chat can open a file in (see "File references" in
[ui.md](ui.md)). The browser opens the editor's URL, which the operating system hands to the editor, so the plugin
only describes it:

| Member | Purpose |
|---|---|
| `id` | Unique within the plugin. The UI and the setting `editor` know it as `<plugin>:<id>`, eg. `vscode:vscode` |
| `title` | The editor's name, eg. "VS Code", shown in the Settings dialog |
| `url` | The URL that opens a file. `{path}` is the file's absolute path encoded as a URL's path (`encodeURI`), `{pathParam}` encoded as a query parameter (`encodeURIComponent`), eg. `vscode://file{path}` |
| `lineUrl` | The URL that opens a file at a line, with `{line}` as well, eg. `vscode://file{path}:{line}`. Used when the reference has a line |

- The editors of all enabled plugins are available, in the order of the plugins. Enabling or disabling a plugin adds
  or removes its editor right away, in every open browser.
- The setting `editor` (see [settings.md](settings.md)) chooses which one is used. With one editor that one is used,
  without a choice; with none there is no Open in editor.

### Following changes to workspaces

A plugin can have `workspaceChanged(context)`. The core calls it after a workspace's properties (its title or
folders) were changed in its Properties dialog (the API call `updateWorkspace`), eg. so the plugin can update a file it
made for the workspace. `context` is the same as for a workspace action (with the new title and folders), except
that `dataDir` isn't created: it doesn't exist if the plugin never made anything for the workspace.

- It runs after the change is stored, and the change returns once every plugin is done.
- An error it throws is logged by the backend, not shown in the UI: the change of the workspace stands.

## Writing a plugin

1. Create `src/plugins/<name>/index.ts` that exports `title`, `description`, optionally `settingFields`, and
   `createPlugin(settings)`, returning a `Plugin`. `settings` is what `plugins.yml` has for it. `createPlugin` is
   called again whenever the plugin is enabled or its settings change, so keep state in what it returns.
2. Add it to `available` in `src/server/plugins.ts`.

A plugin may import types from `src/server/plugins.ts`. The core never imports from a plugin.

Plugins are part of this repository for now. Loading them from elsewhere (so the WebHare plugin can be shipped
separately) only needs another way to fill `available`.

## The WebHare plugin

`src/plugins/webhare/` lets a workspace work in a WebHare installation's platform checkout or in one of its modules.

Its settings page **WebHare** has one setting, **Command to run wh** (`command`), eg.
`/path/to/runkit @myserver wh`. Empty: `wh`.

| Type | Value | Resolves to |
|---|---|---|
| `webhare:platform` | none | The platform checkout: `wh getrootdir` (its parent if that is the `whtree` itself) |
| `webhare:worktree` | the worktree's name | `.claude/worktrees/<name>` in the platform checkout |
| `webhare:newworktree` | the new worktree's name | `.claude/worktrees/<name>` in the platform checkout, created when the workspace stores it |
| `webhare:module` | the module's name | `wh getmoduledir <module>` |

The platform checkout's three types are one group, **WebHare platform**, in the folder picker: a radio button for the
group, with the choices below it as radio buttons of their own:

- **Main checkout**: the platform checkout itself.
- **Existing worktree**: a select of the git checkouts in `.claude/worktrees/` of the platform checkout (a folder there
  without a `.git` isn't offered). A worktree that is gone is reported as missing.
- **New worktree**: a name (letters, digits, dots, dashes and underscores; it is the folder's name, so no slashes).
  The picker only previews its path. When the workspace is stored (Add, or OK in its Properties), the plugin runs
  `git worktree add -b worktree-<name> .claude/worktrees/<name>` in the platform checkout, which branches from its
  HEAD, as Claude Code names its worktrees. Cancelling the dialog creates nothing. A name that already exists is
  refused: choose it as an existing worktree instead. Changing the title of the workspace doesn't create it again.

The modules to choose from come from `wh getmodulelist`.

The plugin talks to WebHare only by running `wh`, so Hooivork doesn't depend on any WebHare code and WebHare
doesn't need to be running. Answers are cached for a minute. It serves one WebHare installation.

## The VS Code plugin

`src/plugins/vscode/` adds VS Code as an editor for Open in editor in the chat (`vscode:vscode`, with the URL
`vscode://file/<path>:<line>`). This doesn't use the command from its settings.

It also adds **Open in VS Code** to the context menu of every workspace, and as a toolbar button while a
workspace is selected, but only in a browser on the computer Hooivork runs on (the action is `local`, see "Workspace
actions"): VS Code opens there. It opens the workspace's folders as one VS Code workspace:

- It writes `<slug>.code-workspace` in `~/.hooivork/workspaces/<workspace id>/vscode/`, where the slug is the workspace's
  title in lowercase letters, digits and dashes (eg. "Fix the frobnicator!" becomes `fix-the-frobnicator`; a title
  without any of those becomes `workspace`).
- The file's `folders` lists the workspace's folders in their order (the primary folder first), with their absolute
  paths (so the file keeps working wherever `~/.hooivork` is). A folder that can't be resolved is left out; if none
  can be, it fails with an error.
- The settings of its **Settings for the workspace (YAML)** field (`workspaceSettings`) are merged into the file's
  `settings`: each one replaces the same setting in the file, and the other settings stay. Only valid YAML is applied.
  If it isn't, the workspace still opens, without these settings, and the error bar says why. A setting removed from
  the field stays in the file, since the file also holds what you changed in VS Code.
- It is written again every time you open it. Only `folders` and the settings from the field are replaced: whatever
  else VS Code (or you) put in the file stays. A file that isn't plain JSON (eg.
  you added comments) isn't overwritten: opening fails with an error until you fix or remove it.
- When the workspace was renamed, the file of the old title is renamed to the new one (keeping its contents), so
  there is only ever one.
- When the workspace's folders change in its Properties dialog and the file exists (the workspace was opened in VS
  Code before), its `folders` are updated right away. VS Code follows changes to an open workspace file, so a window
  that has it open gets the new folders without opening it again. This keeps the file's name, also when the title
  changed, as the window has it open by that name: the next Open in VS Code renames it. The file isn't touched when
  its folders are the same already (eg. only the title changed), or when none of the folders can be resolved (that
  would empty the window). A file that isn't plain JSON is left alone; the backend logs that.
- It then opens the file in VS Code, with the command from its settings page **VS Code** (`command`), the file
  added as the last argument. Default on macOS: `open -a "Visual Studio Code"`, otherwise `code`. Another editor
  that understands `.code-workspace` files (eg. `open -a Cursor`) works too.

Before it opens the file, it makes sure Hooivork's VS Code extension is installed in VS Code (see
[vscode-extension.md](vscode-extension.md)), so the window shows the workspace's conversations:

- **Install the Hooivork extension in VS Code** (`installExtension`, a checkbox on its settings page, on by
  default) turns this off.
- It asks VS Code's command line tool which extensions it has (`--list-extensions --show-versions`) and, if this
  version of `webhare.hooivork-vscode` isn't among them, installs it from the `.vsix` that comes with Hooivork
  (`--install-extension <vsix> --force`). An older or newer version is replaced, so it always matches the backend.
  Once it knows a version is installed it doesn't ask again until the backend restarts.
- The tool is the setting **VS Code's command line tool** (`cli`). Default on macOS: `code` inside the app
  (`/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code`) if it's there, otherwise `code`. For
  another editor, its own tool (eg. `cursor`).
- The `.vsix` is made by `npm run build` (`dist/vscode/hooivork-vscode.vsix`). A checkout that wasn't built has
  none: then it opens the window without installing anything.
- If installing fails, the window is still opened, and the error says the extension couldn't be installed.

Its settings page has a button **Reinstall the extension in VS Code** (a settings action), for when VS Code should
get the extension again although it has this version, eg. after you changed its UI while developing (the version
only changes with a new Hooivork, so Open in VS Code doesn't install it then). The extension's view offers the same
itself, with **Update** when it is out of date (see "Keeping it up to date" in
[vscode-extension.md](vscode-extension.md)); this button is for when you want it through the command line tool, or
in an editor whose view isn't loaded:

- When Hooivork runs from a checkout (`vscode-extension/src/` is there), it first builds the `.vsix` from the
  sources with `npm run build:vsix` (`buildExtension` in `src/server/vscodeextension.ts`, shared with the view's
  Update), so it never installs a `.vsix` that is older than the sources. If the build
  fails, it shows the end of its output and installs nothing. The npm package has no sources and doesn't build.
- It always installs the `.vsix` with the command line tool from the settings (`--install-extension <vsix>
  --force`), without asking which version VS Code has.
- When it's done, it says which version it built and installed and when that `.vsix` was built, and that you need to run
  **Developer: Reload Window** in the VS Code windows that show Hooivork, as a running extension isn't replaced.
- Without a `.vsix` (the build made none), it fails with an error saying to run `npm run build:vsix`; if the tool
  fails, its error is shown.

## The Nova plugin

`src/plugins/nova/` only adds Nova as an editor for Open in editor in the chat (`nova:nova`, with the URL
`nova://open?path=<path>&line=<line>`). It has no settings, so no page in the Settings dialog.
