# Plugins

The core of Hooivork knows nothing about the environment you work in, or the tools you use with it. A plugin adds
that knowledge. Plugins are
optional: only the ones listed under `plugins` in `~/.hooivork/config.yml` are loaded, and without any Hooivork
works with plain folders.

## What a plugin can do

- Add **working folder types**, see below.
- Add **workspace actions**: items in the context menu of every workspace, eg. "Open in VS Code", see below.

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
| `resolve(value)` | The absolute path. Called when a conversation or terminal starts, and to show the path |
| `describe(value)` | Short text for the folder, eg. in the Folder column of the workspace list. Must not be slow |

The core has one type itself: `folder`, whose value is the path (`~` is the home folder).

A workspace folder whose type isn't available (its plugin was disabled) stays in the workspace, shown as its raw type
and value with an error. If it is the primary folder, starting a conversation or terminal fails with that error until
the plugin is enabled again or another folder is made primary; a secondary one is left out of Claude's folders.

### Workspace actions

An action (`WorkspaceAction`) has an `id` (unique within the plugin, the UI knows it as `<plugin>:<id>`), a `title`
(the menu item) and `run(context)`. The items of all loaded plugins are in the workspace's context menu, between
New terminal and Properties…, in the order of the plugins. Choosing one runs it in the backend; an error it throws is
shown in the UI's error bar.

`context` has the workspace's id and title, its folders as absolute paths (the primary folder first; folders that
can't be resolved are left out, as are duplicates), and `dataDir`: a folder of the plugin's own in the workspace's
folder, `workspaces/<task id>/<plugin name>/`, created before the action runs and deleted with the workspace.

## Writing a plugin

1. Create `src/plugins/<name>/index.ts` that exports `createPlugin(settings)`, returning a `Plugin`. `settings` is
   what `config.yml` has under `plugins.<name>`.
2. Add it to `available` in `src/server/plugins.ts`. It is imported only when the configuration lists it.

A plugin may import types from `src/server/plugins.ts`. The core never imports from a plugin.

Plugins are part of this repository for now. Loading them from elsewhere (so the WebHare plugin can be shipped
separately) only needs another way to fill `available`.

## The WebHare plugin

`src/plugins/webhare/` lets a task work in a WebHare installation's platform checkout or in one of its modules.

```yaml
plugins:
  webhare:
    command: [/path/to/runkit, "@myserver", wh]   # how to run wh. Default: [wh]
```

| Type | Value | Resolves to |
|---|---|---|
| `webhare:platform` | none | The platform checkout: `wh getrootdir` (its parent if that is the `whtree` itself) |
| `webhare:module` | the module's name | `wh getmoduledir <module>` |

The modules to choose from come from `wh getmodulelist`.

The plugin talks to WebHare only by running `wh`, so Hooivork doesn't depend on any WebHare code and WebHare
doesn't need to be running. Answers are cached for a minute. It serves one WebHare installation.

## The VS Code plugin

`src/plugins/vscode/` adds **Open in VS Code** to the context menu of every workspace. It opens the workspace's
folders as one VS Code workspace:

```yaml
plugins:
  vscode:
    command: [code]   # how to open a file in VS Code. Default on macOS: [open, -a, Visual Studio Code], otherwise [code]
```

- It writes `<slug>.code-workspace` in `~/.hooivork/workspaces/<task id>/vscode/`, where the slug is the workspace's
  title in lowercase letters, digits and dashes (eg. "Fix the frobnicator!" becomes `fix-the-frobnicator`; a title
  without any of those becomes `workspace`).
- The file's `folders` lists the workspace's folders in their order (the primary folder first), with their absolute
  paths (so the file keeps working wherever `~/.hooivork` is). A folder that can't be resolved is left out; if none
  can be, it fails with an error.
- It is written again every time, so a change to the folders applies the next time you open it. Only `folders` is
  replaced: whatever else VS Code (or you) put in the file, eg. `settings`, stays. A file that isn't plain JSON (eg.
  you added comments) isn't overwritten: opening fails with an error until you fix or remove it.
- When the workspace was renamed, the file of the old title is renamed to the new one (keeping its contents), so
  there is only ever one.
- It then opens the file with `command`, the file added as the last argument. Another editor that understands
  `.code-workspace` files (eg. `[open, -a, Cursor]`) works too.
