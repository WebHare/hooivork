# Hooivork

A browser UI for running Claude Code on many pieces of work at once. Hooivork keeps your work in **workspaces**,
each with its own folders, Claude Code conversations, terminals and todo list, and shows which of them need you.

- **Workspaces.** A workspace is a piece of work with a title and the folders it works in: a primary folder where
  conversations and terminals start, and any number of other folders that Claude gets access to as well. The list
  of workspaces shows the status of each one's most urgent conversation.
- **Claude conversations**, run through the Claude Agent SDK on your existing Claude Code login and shown as a
  chat. You answer Claude's questions and permission requests in the chat ("Always allow" included), can send a
  message while Claude is still working, and change the model or permission mode. Every conversation shows its
  status: Working, Needs your input, Has a question, Background task, Done. "Open in Terminal" continues it in the
  `claude` command line.
- **Terminals.** Bash shells in the browser. A terminal is its recorded output, not a process: it survives a
  restart of Hooivork and can be resumed with a new shell in the folder where it ended.
- **Todo lists.** Every workspace has a todo list for the things you still have to do yourself. Ask Claude to remind
  you of something and it puts it on the list.
- **Notifications.** Optional desktop notifications when a conversation or terminal needs you while you're looking
  elsewhere.
- **An app of its own.** Chrome and other Chromium browsers can install Hooivork as an app, in a window of its own.
- **Plugins** for specific environments and tools, such as [WebHare](#working-with-webhare) and
  [VS Code](#opening-a-workspace-in-vs-code).

## Getting started

Requires Node 24 or newer, and Claude Code logged in for the user running Hooivork. Developed on macOS.

```sh
npm install -g hooivork
hooivork
```

Open the URL it prints. It contains the access token; after the first visit a cookie remembers it. Add `--open` to
open it in your browser, `--port <port>` for another port than 7775.

Hooivork keeps its data and configuration in `~/.hooivork/` (see [doc/storage.md](doc/storage.md)). If you used it
when it was still called UniCoder, it moves `~/.unicoder/` there the first time it starts.

Stopping or restarting Hooivork ends every open shell and any Claude turn that is still running. The terminals and
conversations themselves are kept, and can be resumed.

### From the source

```sh
npm install
npm run build
npm start
```

For working on Hooivork itself use `npm run dev` instead: the UI is then hot-reloaded while the backend, and so
your shells, keep running. See [doc/development.md](doc/development.md).

## Working with WebHare

Without plugins a workspace's folders are plain folders. The WebHare plugin also lets a workspace work in a WebHare
installation's platform checkout or in one of its modules, chosen by name (which keeps working when the module
moves). To enable it, add it to `~/.hooivork/config.yml` (create the file if it doesn't exist):

```yaml
plugins:
  webhare: {}
```

The plugin runs the `wh` command to find the platform folder and the modules, so `wh` must work for the user
running Hooivork. If `wh` isn't on your `PATH`, or you use WebHare runkit, set `command` to how `wh` should be run:

```yaml
plugins:
  webhare:
    command: [/path/to/webhare-runkit/bin/runkit, "@myserver", wh]
```

The configuration is read only when Hooivork starts, so restart it afterwards. The workspace dialog then offers two
more types of folder:

- **WebHare platform**: the platform checkout (from `wh getrootdir`)
- **WebHare module**: a module, chosen from `wh getmodulelist` and found with `wh getmoduledir`

WebHare doesn't need to be running. The plugin serves one WebHare installation. For details see
[doc/plugins.md](doc/plugins.md).

## Opening a workspace in VS Code

Add the VS Code plugin to `~/.hooivork/config.yml` and restart Hooivork:

```yaml
plugins:
  vscode: {}
```

Every workspace's context menu then has **Open in VS Code**, which opens all of the workspace's folders, in their
order, as one VS Code workspace. See [doc/plugins.md](doc/plugins.md).

## Security

Whoever can reach Hooivork gets a shell as you. It therefore listens on 127.0.0.1 only and requires the access
token. Don't change `host` in the configuration unless you know who can reach that address.

## Documentation

See [doc/](doc/README.md). Instructions for coding agents are in [AGENTS.md](AGENTS.md).

## License

Copyright © 2026 WebHare bv. Licensed under the GNU General Public License version 2. See [LICENSE](LICENSE).
