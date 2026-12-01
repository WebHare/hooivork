# Plugins

The core of Hooivork knows nothing about the environment you work in. A plugin adds that knowledge. Plugins are
optional: only the ones listed under `plugins` in `~/.hooivork/config.yml` are loaded, and without any Hooivork
works with plain folders.

## What a plugin can do

For now one thing: add **working folder types**, ways to point at a folder other than by its path. They can be
used for the folders of a workspace (see "Workspaces" in [ui.md](ui.md)). A type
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

Choosing a folder is built from this description, so a plugin needs no code in the browser.

A workspace folder whose type isn't available (its plugin was disabled) stays in the workspace, shown as its raw type
and value with an error. If it is the primary folder, starting a conversation or terminal fails with that error until
the plugin is enabled again or another folder is made primary; a secondary one is left out of Claude's folders.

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
