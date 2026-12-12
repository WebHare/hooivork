# Spike: a native Electron webview per conversation

Not part of Hooivork. This is a throwaway experiment to decide whether a conversation's **Browser** tab can show
its web page natively when Hooivork runs in Electron, while browsers that open Hooivork get a screencast of the same
page and Claude drives that same page over CDP (the Chrome DevTools Protocol).

The design it checks: each conversation has one page, a `WebContentsView` owned by Electron's main process. The
Electron window places it over the Browser tab. Browsers get `Page.startScreencast` frames of it, and Claude's tools
use `webContents.debugger`. The question that decides whether this works: **does a page keep working while its view
isn't shown**, eg. while you look at another conversation and Claude or a browser viewer is using it?

## Running it

```sh
cd spikes/electron-webview
npm install
npm start
```

It opens a window, runs the checks (about 30 seconds), prints a table and quits. Screenshots and `report.json` go to
`out/` (or `SPIKE_OUT`). `npm start -- --keep-open` leaves the window open afterwards. On Linux as root, add
`-- --no-sandbox`; without a display, run it with `xvfb-run -a`.

## What it measures

For each state of the view, during 3 seconds (`SPIKE_MEASURE_MS`):

| Column | Meaning |
|---|---|
| `screencastFps` | Frames per second from `Page.startScreencast` (the page animates, so a working page gives ~60) |
| `timerTicksPerSec` | `setInterval` (100 ms) runs in the page: ~10 means JavaScript runs at full speed |
| `rafPerSec` | `requestAnimationFrame` callbacks: ~60 means the page renders |
| `consolePerSec` | `Runtime.consoleAPICalled` events arriving over CDP (the page logs every tick) |
| `cdpClickArrived` | An `Input.dispatchMouseEvent` click reached the button |
| `cdpScreenshot` | `Page.captureScreenshot` returned an image (5 s timeout) |
| `capturePage` | Electron's `webContents.capturePage()` returned an image (5 s timeout) |

The states: `1-shown` (in the window, the baseline); `2-detached` (removed from the window, as when another
conversation is selected); `3-offscreen` (still in the window but moved outside it, at x = -5000);
`4-detached-invalidate` (detached, with `webContents.invalidate()` every 100 ms); `5-window-minimized`;
`6-window-hidden` (as when the app is closed to the tray).

Then it opens DevTools on the page and checks that the debugger still works, and that it can attach again (as after
a backend restart) while DevTools is open.

## Results

Electron 45.7.0 (Chrome 156, Node 24.23), Linux under Xvfb, no GPU:

| State | Screencast fps | Timers/s | rAF/s | Console/s | CDP click | CDP screenshot | capturePage |
|---|---|---|---|---|---|---|---|
| 1-shown | 60 | 10 | 60 | 10 | yes | yes | yes |
| 2-detached | **0** | 10 | **0** | 10 | yes | **times out** | **times out** |
| 3-offscreen | 60 | 10 | 60 | 10 | yes | yes | yes |
| 4-detached-invalidate | **0** | 10 | **0** | 10 | yes | **times out** | **times out** |
| 5-window-minimized | 60 | 10 | 60 | 10 | yes | yes | yes |
| 6-window-hidden | 60 | 10 | 60 | 10 | yes | yes | yes |

DevTools: the debugger keeps working while DevTools is open, and attaching again with DevTools open works.

### What this means

- **A view removed from the window stops rendering.** JavaScript, console events and CDP input still work, but there
  are no screencast frames and screenshots hang, even with `backgroundThrottling: false` and forced invalidation.
  So Claude would be blind and browser viewers would see a frozen page. **Don't detach a conversation's view when
  you switch conversations.**
- **Keeping it in the window but off-screen works fully.** That's how to "hide" a page: every page that is open
  stays a child of the window, and only the selected one gets the Browser tab's bounds. The others get bounds
  outside the window. This is also what to do while a Hooivork dialog or menu would otherwise be covered by the
  native view.
- **Debugger and DevTools can be used together**, also after reattaching.
- A minimized or hidden window keeps rendering **here**, but Xvfb has no occlusion tracking. On macOS, Chromium stops
  painting windows that are hidden, minimized or fully covered (occlusion). **Run this spike on macOS before relying
  on it**, especially states 5 and 6 (the app closed to the tray). If those fail, possible fixes are
  `app.commandLine.appendSwitch("disable-backgrounding-occluded-windows")` (and possibly
  `disable-renderer-backgrounding`), or a separate, never-shown window that holds the pages that aren't on screen.
- Send CDP commands only after something was loaded in the view: a command sent to a view that never navigated
  hangs (found while writing the spike, see `attach()` in `main.mjs`).
