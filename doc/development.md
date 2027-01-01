# Working on Hooivork

## Running it

```sh
npm install
npm run dev
```

Open the URL it prints. `npm run dev` is `node src/server/launcher.ts --dev` (the launcher, which runs
`main.ts` and can restart it, see "Restarting the backend" in [architecture.md](architecture.md)); add `--open` to open the browser, or
`--port <port>`.

## What needs a restart

| You change | What happens |
|---|---|
| The UI (`src/client`) | Vite hot-reloads it in the browser. The backend and the Claude turns are not touched |
| `vite.config.ts`, `vite.commands.ts` | Vite restarts itself. The backend keeps running |
| The backend (`src/server`, `src/plugins`, `src/shared`) | Nothing, until you restart the backend (`/restart` in the message box, Settings → About → Restart backend, or by hand) |
| `src/hooivork.yaml` (see [commands.md](commands.md)) | Vite reloads the page with the new commands. The backend uses them after a restart |
| `src/claude-plugin/` (see "Hooivork's skill" in [conversations.md](conversations.md)) | Claude Code reads it when it starts: the next turn of a conversation that isn't kept running has the change, no restart needed |
| The launcher (`src/server/launcher.ts`) | Nothing, until you stop and start Hooivork by hand: a restart keeps the launcher |
| `~/.hooivork/config.yml` | Nothing, until you restart the backend |

Restarting the backend cuts off running Claude turns. That is why the backend is deliberately not started with `node --watch`.

To try out backend changes without cutting off the conversations you are working in, start a second backend with its own data
folder and port:

```sh
HOOIVORK_HOME=/tmp/hooivork-dev node src/server/main.ts --dev --bypass-lock --port 7799
```

To try out restarting, start it with `node src/server/launcher.ts` instead, with the same arguments.

`--bypass-lock` is passed on to Vite: it refuses to start a second dev server for the same project ("Found another
Vite dev process for this project") unless it gets that flag.

Hot-reloading the chat's own code creates that pane again: the chat fetches its items again. Editing `src/client/socket.ts` reconnects the WebSocket.

The VS Code extension isn't part of this: build it with `npm run build:vscode` and reload its window, see
[vscode-extension.md](vscode-extension.md).

## Checks

```sh
npm run check      # tsc --noEmit, for the backend and the UI together
npm test           # node --test, see test/
npm run test:live  # the live tests with the real Claude, see below
```

`./test.sh` runs the checks every change must pass, in order: `npm run check`, `npm test` and `npm run build`. It
expects the dependencies to be installed already. GitHub Actions (`.github/workflows/build.yml`, on Linux and macOS)
runs `npm ci` and then `./test.sh`, so a check that should run in CI goes into `test.sh`, not into the CI file. The
live tests need a Claude login, so CI doesn't
run them.

`npm test` covers what needs no browser or real Claude: the state file, working folders, ids, access control,
rendering the conversation log, and running conversations (with a fake Claude). The tests run against a temporary
`HOOIVORK_HOME`. The UI was tested by hand in the browser.

### Popups inherit text styles

A popup that is rendered inside the element that opens it (`.usage__popup`, `.updates__popup`, `.command-menu`) inherits
that element's `white-space`, `color`, `font-size` and so on. This broke the usage popup: the status line below the
message box got `white-space: nowrap`, and the text in the popup ran out of it. So:

- A popup sets its own `white-space: normal`, `color` and `font-size`, as `.usage__popup` does.
- Before you put `white-space: nowrap` (or another inherited text style) on a container, look for popups inside it,
  and preferably put it on the elements that need it instead.
- After changing a popup or something around it, open every popup in it in the browser, with long texts (a full date,
  a warning, a long path) and at a phone's width. No text may stick out: `scrollWidth` is at most `clientWidth`.

### Conversations without Claude

`ConversationRunner` takes the function that runs a turn as an option (`query`, by default the SDK's). The tests
in `test/conversations.test.ts` replace it with a scripted fake Claude (`test/fakeclaude.ts`): an async generator
that yields the SDK messages Claude Code would send, and calls `turn.ask(toolName, input)` to go through the
runner's `canUseTool` like Claude Code does. That covers questions, permission requests, Stop and the statuses
quickly and deterministically, through the API calls the browser uses:

```ts
const claude = fakeClaude(async function* (turn) {
  yield init("session-id", cwd);
  const answer = await turn.ask("AskUserQuestion", { questions: [...] });
  yield resultMessage();
});
const runner = new ConversationRunner({ query: claude.query, stopGraceMs: 50 });
```

A message sent while a turn runs waits in the fake until the script takes it into the turn with
`yield* turn.takeQueued()` (as Claude Code does when it gets tool results; `await turn.messageArrived()` waits for
one), or else starts the next run. The fake sends the `command_lifecycle` and `user_message_uuids` Claude Code sends
for it. Its `cancelAsyncMessage()` drops a message no run took yet, like Claude Code's `cancel_async_message`.

`until(runner, convId, live => ...)` in `test/helpers.ts` waits for a live state.

With a fake `query` the runner doesn't decide what Claude wants after a turn (`classify` defaults to none then), so
a test never reaches the real Claude by accident. `test/turnoutcome.test.ts` passes a fake `classify` to test the
"Has a question" status.

`test/push.test.ts` drives the push server with fake WebSockets (browsers sending `view`), to test which
conversations count as seen and how that makes them unread.

### Live tests

`npm run test:live` runs `test/live/*.live.ts` with the real Claude, on your Claude login, with Haiku (set
`HOOIVORK_LIVE_MODEL` for another model). They check what the fake can't: that Claude Code really sends
`AskUserQuestion` and permission requests through `canUseTool`, accepts our answers, and ends a turn cleanly when
it is stopped while waiting, that Claude reads the files sent along with a message without asking, and that Haiku
tells a question in Claude's final message from a finished turn (`turnoutcome.live.ts`), and that Claude reports a turn
that waits for you with `report_open_question` (on Sonnet: Haiku often ignores that tool). They take about a minute, cost a little, and depend on what the model does, so
they aren't part of `npm test`. They use a temporary `HOOIVORK_HOME` and working folder and `persistSession: false`,
so they leave no transcripts in `~/.claude`. Only the test that a conversation gets Claude's title keeps its session,
and removes its transcript afterwards.

## Notes

- The backend's TypeScript is run by Node itself (type stripping), so it can only use syntax that can be erased.
  See the rules in `AGENTS.md`.
- Vite's own port is a random free one and only reachable from this machine. Opening it directly shows the UI
  without a working API; always use the backend's URL.
- If the backend is killed with SIGKILL or crashes, the Vite subprocess is left behind. It is harmless (a new
  backend starts its own on another port) but has to be killed by hand.
- The build warns that the bundle is larger than 500 kB. That is React and React Aria in one chunk, and not a problem
  for a local application.

## Known limitations

- macOS is what it was developed and tested on. Logging in to an account from Settings opens macOS Terminal.
- One user, one machine.
- See also the limitations in [conversations.md](conversations.md).

## Ideas

- Also count conversation activity as a workspace update.
- Archive or close workspaces instead of only deleting them.
- Start conversations in a git worktree per workspace.
- Update the conversation's log during long turns too.
- Load plugins from outside this repository.
- Wrap it in Electron for a window of its own.

## Publishing to npm

Hooivork is published to npm as `hooivork`, so it can be installed with `npm install -g hooivork` and started as
`hooivork`.

- Node refuses to strip types from files in `node_modules`, so the package can't run `src/server` directly as a
  checkout does. `npm run build` therefore also compiles the backend (`src/server`, `src/shared`, `src/plugins`)
  into `dist/` with `tsconfig.server.json`, rewriting the `.ts` imports to `.js`.
  `dist/server/launcher.js` is the `hooivork` command; it runs `dist/server/main.js`, which finds the UI in
  `dist/client` just as `src/server/main.ts` does.
- The package only contains `dist/` (plus `package.json`, `README.md` and `LICENSE`). `--dev` doesn't work from it.

### Releasing

GitHub Actions (`.github/workflows/build.yml`) runs `./test.sh` on Linux and macOS for every push and pull request
(the `build` job is the one check to require for merging), and publishes to npm when a tag `v<version>` is pushed:

```sh
npm version <patch|minor|major>   # updates package.json, package-lock.json and the VS Code extension's and the app's version, commits and tags v<version>
git push github main --follow-tags
```

The publish job only runs after the tests passed, refuses a tag that doesn't match the version in `package.json`,
and publishes the tarball the tests built (`npm pack`). `npm pack` locally builds the same tarball, to check what
would be published.

The same tag also builds the macOS app (`.github/workflows/app.yml`), signed and notarized, into a draft GitHub
release: publish that release to let installed apps update. See "Packaging" in [electron.md](electron.md).

It publishes with npm's *trusted publishing*: npm trusts this repository's workflow through OIDC, so there is no
npm token in the repository, and every version gets a provenance attestation (shown as "Built and signed on GitHub
Actions" on npmjs.com, checked by `npm audit signatures`). That needs, once:

1. The package to exist on npm, which needs one publish by hand from a clean checkout of the tag:
   `npm login`, then `npm publish --access public`.
2. On npmjs.com, the package's Settings → Trusted publishing → GitHub Actions: organization `WebHare`, repository
   `hooivork`, workflow `build.yml`, environment `npm`.
3. On GitHub, the repository's Settings → Environments → `npm`, limited to tags `v*`, and optionally with required
   reviewers so someone approves each publish.
4. Then on npmjs.com, Settings → Publishing access: "Require two-factor authentication and disallow tokens", so the
   workflow (and 2FA by hand) is the only way to publish.
