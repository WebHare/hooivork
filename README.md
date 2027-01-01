# Hooivork

**Always too much on your plate? Running 15 or more Claude conversations at once?**

Hooivork organizes your Claude Code conversations into workspaces. It always shows which conversation needs you,
and helps you stay within your usage limits. It runs in your browser, on your existing Claude Code login.

![Hooivork: workspaces with their status, the conversations of one, and a chat with a question waiting for you](doc/images/screenshot.png)

### See at a glance what needs you

- **Every conversation has a clear status**: Working, Needs your input, Has a question, Blocked, Background task,
  Done. No need to open each one to find out where it is.
- **Questions hidden in Claude's last message are caught.** When Claude ends a turn with "Which file should I
  change?", a small model notices and marks the conversation *Has a question* instead of Done.
- **A waiting count** in the tab title, on the favicon and on the dock icon of the installed app: how many
  conversations, in all workspaces, wait for you.
- **Each workspace shows its most urgent conversation**, so you triage from the list of workspaces.
- **Unread markers** for conversations that finished while you were looking elsewhere, and **desktop
  notifications**, only when you aren't looking at Hooivork.
- **Dismiss** a question you don't want to act on, so it stops asking for attention.
- **Left for you.** Steps only you can do (store a secret, run a command on a server) are listed above the message
  box when Claude finishes, to tick off or dismiss. A short list per conversation, which doesn't nag.

### Park work that waits for someone else

- **Blockers.** Send `/blocked waiting for the pipeline of PR 96` and Hooivork checks it on a schedule. When it's
  resolved the conversation becomes *Unblocked*. Claude never continues by itself, so you see what it does.
- **Background tasks** keep running after the turn ends; the status shows what they're doing.
- **Survives restarts.** A conversation that was cut off shows *Resume*, never Done.

### Stay within your usage limits

- **A usage meter** for the 5-hour, weekly and model-specific limits, with a pace line that shows when you're on
  track to hit a limit before it resets.
- **A context and cache meter**: how full the context is, and how long until the prompt cache expires, so you know
  whether your next message is cheap.
- **The cost of every turn**, and of the conversation so far. `/resume-after-summary` replaces a long, expensive
  context by a summary.

### And more

- **Workspaces** with their own folders and conversations, and a git view of their commits,
  changes and diffs, including the worktrees Claude makes.
- **A chat for Claude** with questions and permission requests ("Always allow" included), messages while Claude
  works, model and permission mode, and forking from any of your messages.
- **Claude's task list**: if you turn it on in the settings, Claude keeps a list of its own work and the conversation
  shows its progress ("Tasks 3/7") above the message box.
- **Drafts**: every conversation keeps its unsent message, and Claude can draft a new conversation for you, in any
  workspace, that you send when you like.
- **A browser per conversation**: Claude opens and drives a real Chrome page (clicks, console, network requests),
  and you see and use the same page in the conversation's Browser tab. Needs Google Chrome, see
  [doc/browser.md](doc/browser.md).
- **An app of its own**: Chrome and other Chromium browsers can install Hooivork in a window of its own. There is also
  an Electron app, where the conversations' browsers are native views: see [doc/electron.md](doc/electron.md).
- **A VS Code extension** that shows a workspace inside VS Code, and **plugins** for
  [WebHare](#working-with-webhare) and [VS Code](#opening-a-workspace-in-vs-code). Enable them in Settings.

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

Stopping or restarting Hooivork ends any Claude turn that is still running. The conversations themselves are kept,
and can be continued.

### From the source

```sh
npm install
npm run build
npm start
```

For working on Hooivork itself use `npm run dev` instead: the UI is then hot-reloaded while the backend, and so
your running Claude turns, keep running. See [doc/development.md](doc/development.md).

## Working with WebHare

Without plugins a workspace's folders are plain folders. The WebHare plugin also lets a workspace work in a WebHare
installation's platform checkout or in one of its modules, chosen by name (which keeps working when the module
moves). To enable it, open **Settings**, go to **Plugins** and tick **WebHare**.

The plugin runs the `wh` command to find the platform folder and the modules, so `wh` must work for the user
running Hooivork. If `wh` isn't on your `PATH`, or you use WebHare runkit, set how `wh` should be run on the
**WebHare** page of the Settings dialog, eg. `/path/to/webhare-runkit/bin/runkit @myserver wh`.

This applies right away. The workspace dialog then offers two more types of folder:

- **WebHare platform**: the platform checkout (from `wh getrootdir`)
- **WebHare module**: a module, chosen from `wh getmodulelist` and found with `wh getmoduledir`

WebHare doesn't need to be running. The plugin serves one WebHare installation. For details see
[doc/plugins.md](doc/plugins.md).

## Opening a workspace in VS Code

Enable the **VS Code** plugin in **Settings** → **Plugins**. Every workspace's context menu then has **Open in VS
Code**, which opens all of the workspace's folders, in their order, as one VS Code workspace. Its settings page sets
another command to open it with (eg. `code`). See [doc/plugins.md](doc/plugins.md).

## Security

Whoever can reach Hooivork gets a shell as you. It therefore listens on 127.0.0.1 only and requires the access
token. Don't change `host` in the configuration unless you know who can reach that address.

## Documentation

See [doc/](doc/README.md). Instructions for coding agents are in [AGENTS.md](AGENTS.md).

## License

Copyright © 2026 WebHare bv. Licensed under the GNU General Public License version 2. See [LICENSE](LICENSE).
