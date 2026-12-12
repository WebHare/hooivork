# The conversation's browser

Each conversation can have a browser of its own: a real Chrome page that runs in the backend. Claude opens and drives
it with its browser tools, and you see and use the same page in the conversation's **Browser** tab, in any browser
that shows Hooivork (also a second window, or another computer through a listener). It's meant for work on web
pages and apps: Claude opens the site you are working on, looks at it, clicks through it, reads the console and the
network requests, and you watch and take over when you like.

`show_page` (see "Web pages in the chat" in [conversations.md](conversations.md)) is something else: it embeds a page
in the chat, in your own browser, and Claude can't see into it.

## Opening it

- **Claude opens it** with `browser_open` when you ask for a browser or for a page to be opened, looked at, tested or
  debugged (the tool server's instructions say so). Hooivork never opens one by itself.
- While a conversation's browser is open, its pane has a **Browser: \<title\>** tab next to **Chat** and **Changes**
  (see "Layout" in [ui.md](ui.md)). When the browser opens while you look at the conversation, it switches to the
  Browser tab. When it closes while that tab is shown, it switches back to the chat. Which tab is shown is kept per conversation while the page is loaded. The message box stays
  below both, so you can talk to Claude while you look at the page.
- It closes with the **×** on its tab (or a middle click on the tab), Claude's `browser_close`, or by itself when
  the conversation's **prompt cache expires** (see "Context and prompt cache" in [conversations.md](conversations.md)):
  the moment the message box covers itself with the "prompt cache expired" overlay. Claude is done with the page for
  now then, and going on costs writing the whole context to the cache again anyway. It doesn't close by itself while
  a turn runs, nor while a Browser tab shows it (its screencast, or the native view in the Electron app): then it
  closes at the first check after that, every 30 seconds. A conversation without a response yet counts as if its cache
  was written when the browser was last used, with the shortest lifetime (5 minutes). A conversation that is gone
  (removed) closes its browser right away. Stopping or restarting the backend closes all of them, also one that is
  still starting.
- It keeps its cookies, storage and logins in the conversation's folder (`<conversation id>.browser/`, see
  [storage.md](storage.md)), so you log in to a site once per conversation. Conversations don't share them. When it
  opens again without an address, it goes back to where it was when it closed (as long as the backend kept running);
  if that page doesn't load any more, it still opens, showing why. Removing the conversation deletes the profile;
  moving it to another workspace closes its browser and moves the profile along.

## The Browser tab

- A toolbar with Back, Forward, Reload, the address (Enter goes there; without `http(s)://` it adds `https://`;
  Escape undoes your edit). The tab's title is the page's, also when the page changes it without loading
  (checked every second while the browser is open).
- Below it the page, as a screencast: the backend sends a JPEG frame whenever the page changes. While the tab is
  shown, the page is sized to fit it (in CSS pixels). When it is open in several places, the last one to open or
  resize the tab sets the size, and the others show the page scaled to fit.
- While Claude emulates a device (`browser_emulate`, see "Emulating a device" below), the toolbar shows a label with
  what it emulates (eg. `390×844, 3×, mobile, touch, dark`) and a **×** that stops it. An emulated size isn't the
  tab's: the page keeps it when the tab is resized, and the tab shows it scaled down to fit, but never larger than it
  is.
- Your mouse (move, buttons, double click, wheel), keyboard and pasted text go to the page. Click the page first to
  give it the keyboard (a blue outline shows it has it). F12 stays Hooivork's own. Ctrl+V / Cmd+V pastes your
  clipboard's text into the page (the browser may ask for permission to read the clipboard).
- A dialog of the page (`alert`, `confirm`, `prompt`) shows as a bar above the page, with its message, a field for a
  prompt's answer, OK and (except for an alert) Cancel. The page waits until it is answered, by you there or by
  Claude with `browser_handle_dialog`. A page that asks whether you want to leave it (`beforeunload`) always may.
- Switching to the Chat tab, or to another conversation, stops the screencast. Coming back shows the last frame until
  a new one arrives.

### Limitations

- A screencast isn't a native view: scrolling and typing are a bit less smooth than in a real window.
- Text input methods (IME, eg. for Chinese or Japanese) and dragging files into the page don't work. File pickers
  don't open.
- One page per conversation: a link that opens a new tab or window, or a popup, opens in the page itself.
- Keyboard shortcuts with Cmd on macOS (eg. Cmd+A to select all) don't do what they do in a real Chrome window.
- No audio.

## Claude's browser tools

In Hooivork's tool server (`src/server/browsertools.ts`). They all work on the conversation's one page.

Claude reads the page with `browser_snapshot`: its accessibility tree in YAML (Playwright's `ariaSnapshot` in its
`ai` mode), with a ref for each element, eg. `button "Save" [ref=e12]`. The tools that act on an element take that
`ref` (it stays valid until the page changes), or a Playwright `selector` (CSS, `text=…`, `role=…`) when there is no
ref, and an optional `element`: what it is, in words, for you to read in the permission prompt. Each action answers
with the page's address and title afterwards, and with the dialog it opened, if any.

| Tool | What it does | Asks permission |
|---|---|---|
| `browser_open({ url? })` | Opens the browser (and the Browser tab) at the address, or where it was | No |
| `browser_navigate({ type?, url? })` | Goes to an address (`type` `url`, the default), or `back`, `forward`, `reload`. Reports an HTTP error status | No |
| `browser_snapshot({ selector? })` | The page (or a part) as its accessibility tree with refs: cheaper than a screenshot | No |
| `browser_screenshot({ ref? \| selector?, full_page? })` | A PNG of what is in view, of the whole page, or of one element | No |
| `browser_wait_for({ text? \| text_gone? \| seconds?, timeout? })` | Waits until a text shows (or is gone), or a number of seconds | No |
| `browser_click({ ref \| selector \| x, y, double?, button? })` | Clicks an element, or a point of the page | Yes |
| `browser_hover({ ref \| selector })` | Moves the mouse over an element, eg. for a menu or tooltip | Yes |
| `browser_drag({ from_ref \| from_selector, to_ref \| to_selector })` | Drags an element onto another | Yes |
| `browser_type({ ref? \| selector?, text, submit? })` | Fills a field (or types at the focus), Enter with `submit` | Yes |
| `browser_press({ key })` | Presses a key or combination, eg. `Escape`, `Shift+Tab` | Yes |
| `browser_handle_dialog({ accept, prompt_text? })` | Answers the open `alert`, `confirm` or `prompt` | Yes |
| `browser_evaluate({ expression })` | Runs JavaScript in the page, as in the console; returns the result as JSON | Yes |
| `browser_console({ errors_only?, clear? })` | The console: logs, errors, uncaught exceptions and dialogs (the last 300) | No |
| `browser_network({ failed_only?, filter? })` | The network requests with their status (the last 300) | No |
| `browser_emulate({ width?, height?, device_scale_factor?, mobile?, touch?, user_agent?, color_scheme?, reset? })` | Emulates a device or window size until reset, see below | No |
| `browser_close()` | Closes the browser and the tab | No |

### Why these tools

The set is the common core of two browser tool servers for agents:

- **Chrome DevTools MCP** (`chrome-devtools-mcp`): `navigate_page` (url, back, forward, reload), `take_snapshot`
  (the accessibility tree with a uid per element), `take_screenshot`, `click`, `hover`, `drag`, `fill`/`type_text`,
  `press_key`, `handle_dialog`, `wait_for`, `evaluate_script`, `list_console_messages`, `list_network_requests`, and
  pages (`new_page`, `list_pages`, `select_page`, `close_page`). Its `--slim` mode keeps only navigate, evaluate and
  screenshot.
- **VS Code's integrated browser** (its tools for Copilot): `openBrowserPage`, `readPage` (an `ariaSnapshot` with
  `[ref=eN]`, found again with the `aria-ref=` selector), `screenshotPage`, `navigatePage`, `clickElement`,
  `typeInPage`, `hoverElement`, `dragElement`, `handleDialog` and `runPlaywrightCode`.

Both read the page as an accessibility tree with refs, act on elements by ref, and answer dialogs; Hooivork does the
same, the way VS Code does it. Left out, because Hooivork has one page per conversation or because they are rarely
needed: the page tools (one page), `fill_form` (`browser_type` per field), `upload_file` (no file pickers yet),
performance traces, memory snapshots, network throttling and running Playwright code (`browser_evaluate` runs
JavaScript in the page instead). The console and network tools stay, because looking at them is what the developer
tools are for. Emulation (Chrome DevTools MCP's `emulate` and `resize_page`, VS Code's emulation) stays too: checking
a page at a phone's size, or at a given window size, is a common request that the Browser tab's own size can't meet.

### Emulating a device

`browser_emulate` is the developer tools' device mode for Claude:

- `width` and `height` set the page's size in CSS pixels (200 to 4096), eg. 800×600 or a phone's 390×844. Without
  them the page keeps the Browser tab's size. `device_scale_factor` sets `window.devicePixelRatio` (0.5 to 4).
  `mobile` lays the page out as a phone does: its meta viewport counts (a page without one lays out at 980 wide).
  `touch` (by default as `mobile`) gives the page a touch screen: `navigator.maxTouchPoints` and
  `(pointer: coarse)`. `user_agent` replaces the User-Agent, also `navigator.userAgent`. `color_scheme` sets
  `prefers-color-scheme` to `light` or `dark`.
- Each call replaces the previous emulation as a whole; a call without anything to emulate fails. `reset` stops it,
  as the **×** in the toolbar does: the page gets the Browser tab's size and the browser's own settings again.
- It stays when the page navigates or reloads, until it is reset or the browser closes. It isn't kept when the
  browser opens again.
- A User-Agent or touch only counts for what the page loads or checks after it is set: Claude reloads a page that
  already decided.
- It needs no permission: it changes how the page is shown, not what the page does with your logins.

- Looking, opening, navigating and closing need no permission (they are in `allowedTools`, see conversations.md).
  Acting in the page goes through the permission mode like any other tool: the page has your logins, so a click can
  submit a form, delete something or buy something as you.
- Only `browser_open` is always loaded. The others are deferred behind ToolSearch until Claude needs them, so
  conversations that never use a browser don't carry their descriptions in every turn.
- The tools need the browser to be open: otherwise they answer that Claude should call `browser_open` first.
- Only `http:` and `https:` addresses (and `about:blank`) can be opened: no `file:`, `javascript:`, `data:` or
  `chrome:`.
- Text results are cut off at 40,000 characters.

## Which browser

The backend starts it with Playwright (`playwright-core`, which brings no browser of its own), headless, in this
order:

1. The Chrome or Chromium at the path in the environment variable `HOOIVORK_BROWSER`, if set.
2. The installed Google Chrome.
3. Playwright's own Chromium, if it was installed with `npx playwright install chromium`.

If none of them starts, `browser_open` fails with an error that says so. In the Electron app it is a view in its
window instead (see "In the Electron app").

## How it works

```
Claude ─ browser_ tools ─┐
                         ▼
     backend: BrowserManager (browser.ts) ── Playwright, over a pipe ──▶ Chrome (headless, one per open conversation)
        ▲      │
input ──┘      └── browser.frame, browser.state ──▶ /ws ──▶ Browser tab (BrowserPane.tsx), in every Hooivork window
```

- `src/server/browser.ts`: `BrowserManager` (the singleton `browsers`) keeps the open browsers by conversation and
  emits `state` when one opens, navigates, changes its title or size, or closes. It closes them when their
  conversation's prompt cache expires (`closeExpired`), with the expiry from `browserexpiry.ts`: the transcript's, as
  the context meter works it out (`getContextStats`). It only reads the transcript again once the expiry it knows has
  passed, as an expiry only moves later. `ConversationBrowser` is one of
  them: a Chrome process with a persistent profile, its page, and a CDP session on it.
- Chrome is started by Playwright over a pipe (`--remote-debugging-pipe`): there is no debugging port that other
  processes or pages on the machine could reach. The page has no access to Hooivork's cookie, and requests from it to
  the backend fail the Origin check like any other site's (see "Access control" in architecture.md).
- The screencast is CDP's `Page.startScreencast`, started while at least one Browser tab watches the page and stopped
  when none does. Each frame is acknowledged right away; a WebSocket that still has more than 2 MB to send skips
  frames, so a slow connection gets fewer frames instead of a growing delay. A tab that starts watching gets the last
  frame (or a screenshot) right away, because the screencast only sends a frame when the page changes.
- The Browser tab sends `browser.watch` (the conversation and the tab's size) while it is shown, and `browser.input`
  with the user's input. The backend checks every field of the input (`isBrowserInput` in `src/shared/browser.ts`)
  before it passes it on as CDP `Input.*` commands. A `browser.watch` for a conversation without an open browser
  waits for it: the frames start when Claude opens it. See `src/shared/protocol.ts`.
- `browser.state` goes to every connection, and on each (re)connect the UI fetches all of them (`listBrowsers`), so
  every window knows which conversations have a Browser tab (`src/client/browser.ts`).
- The headless page gets its size from the backend alone, over its own CDP session
  (`Emulation.setDeviceMetricsOverride`): Playwright starts it without a viewport (`viewport: null`). When two CDP
  sessions both set the page's metrics they undo each other's, and `browser_emulate` sets them too. Playwright's
  screenshots reset an emulated pixel ratio, so `ConversationBrowser.screenshot` sets the emulation again after each
  one (clearing it first: Chrome ignores the same metrics twice from one session). The rest of the emulation is CDP's
  `Emulation.setTouchEmulationEnabled`, `setUserAgentOverride` and `setEmulatedMedia`, on the same session.
- The API has `listBrowsers`, `openBrowser`, `navigateBrowser` (the toolbar), `handleBrowserDialog` (the dialog bar),
  `stopBrowserEmulation` (the toolbar's emulation label) and `closeBrowser`.

## In the Electron app

In the Electron app (see [electron.md](electron.md)) the conversation's browser isn't a headless Chrome in the
backend but a native view of the page in the Electron window, over the Browser tab: there is no screencast in that
window, you use the page itself. Claude's tools, the dialog bar, the toolbar and the screencast to other browsers
work the same: the backend drives the view with the same Playwright code, over CDP through the app.
`ConversationBrowser` only asks its `BrowserHost` to size and close the page, which is the one thing that differs.
An emulated size or mobile layout (`browser_emulate`) is set over CDP in the view too, so it also counts while the
view is shown in the window: the page then has the emulated size within the view's place, as in the developer
tools' device mode.

## Not yet

- Opening the browser yourself, without asking Claude (eg. a button in the conversation).
- Keeping the open browsers over a restart of the backend.
- Closing a conversation's browser right away when the conversation is archived (now it closes when its cache
  expires).
