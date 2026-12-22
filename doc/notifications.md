# Notifications

Hooivork can show a desktop notification (through the browser) when a conversation wants you, so you
don't have to keep an eye on its tab.

## Turning them on

Notifications are off until you turn them on in **Settings**, with "Show a desktop notification when ...", or
until Hooivork offers them the first time you send a message.

- **Offered once, at your first message.** When you send a message (or start a conversation) and haven't chosen in
  Settings yet in this browser, Hooivork asks the browser for permission right then: that's when you start waiting
  for Claude, and browsers only ask from a click or key press. Your answer turns them on or off, and is stored, so
  it doesn't ask again (you can still change it in Settings). Where the permission is granted already, eg. in the
  Electron app, which doesn't ask, they're turned on without a question. Where they were denied before, or aren't
  available, they stay off.
- Turning them on asks the browser for permission. If you refuse it, or have blocked notifications for Hooivork
  before, the checkbox can't be turned on, and the dialog explains how to allow them in the browser.
- The setting is kept per browser, in its `localStorage`, not in `settings.yml` like the other settings: the
  browser's permission is per browser too, and you may want them on your desktop's browser only.
- Once they're allowed, **Send a test notification** shows one right away (also while you're looking), so you can
  check that they reach you. Below the button it says what the browser reported: that it passed the notification
  on to the system (its `show` event), that it couldn't show it (`error`), that it refused it (an exception), or
  nothing within 5 seconds. When the browser passed it on but you saw nothing, the operating system hides it: on
  macOS, check System Settings > Notifications for your browser, and Focus (Do Not Disturb).
- **In the Electron app** the dialog and the test notification's result talk about "this app" instead of "this
  browser", and the hint points to System Settings > Notifications > Hooivork on macOS: the page always has the
  permission there, but macOS decides whether it shows the notifications, and the number of waiting conversations on
  the dock icon (see [faq.md](faq.md)).
- Browsers only allow notifications for secure pages: https, or http on `localhost` or `127.0.0.1` (Hooivork's
  default). Otherwise the dialog says notifications aren't available.

## When you get one

A browser shows a notification only while you aren't looking at Hooivork: its tab is hidden (another tab, the
window minimized) or its window doesn't have the focus. While you're working in Hooivork the lists show the same
thing, so it doesn't notify you then.

| What happened | Notification text |
|---|---|
| Claude asks a question (`AskUserQuestion`) | Claude asks: *the first question* |
| Claude asks permission for a tool | *the request's title*, eg. "Claude wants to use Bash" |
| A turn ended, and Claude waits for you (Has a question, see [conversations.md](conversations.md)) | Has a question: *what Claude wants* |
| A turn ended otherwise | Done: *the start of Claude's final message* |
| A turn failed | Error: *the error* |
| A check found a blocker resolved, or its time came (see "Blockers" in [conversations.md](conversations.md)) | Unblocked: *the summary* (*what the check found*) |
| A blocker stopped after the maximum number of checks | Blocker stopped after *n* checks: *the summary* |
| Another conversation sent it a message (see "Messages between conversations" in [conversations.md](conversations.md)) | Message from *the sending conversation*: *the start of the message* |

- There's no notification when you stop a turn yourself, or when a turn is cut off because the
  conversation was removed or Hooivork stops.
- After a turn that ended normally, Hooivork first decides whether Claude waits for you (this takes about 2
  seconds), so you get one notification: either the question or Done.
- The notification's title is the workspace's title. Its text starts with the conversation's name, eg.
  "Fix tests: Has a question: Which branch should I use?". The text is plain, on one line, at most 160 characters.
- Each conversation has at most one notification: a newer one replaces the older one (they share a `tag`). With
  Hooivork open in several browser tabs, every tab shows it, but as they share the tag you see one. A replacement
  alerts you again (`renotify`): otherwise browsers silently replace a notification that's still in the system's
  notification center, and you'd miss the second one.
- Clicking a notification brings Hooivork to the front and selects that workspace and conversation. A notification
  closes by itself when you look at its conversation in Hooivork.

## How it works

- The `ConversationRunner` and the `BlockerRunner` emit `attention` events (`src/server/attention.ts`).
- The push server (`src/server/push.ts`) adds the names of the workspace and the conversation and sends a `notify`
  message to every connected browser.
- The browser (`src/client/notifications.ts`) decides whether to show it: notifications on in this browser,
  permission granted, and you're away (`document.visibilityState`, `document.hasFocus()`). The backend can't know
  whether a window has the focus, so the browser decides.
- Notifications use the plain `Notification` API, without a service worker. So they only arrive while Hooivork is
  open in a browser tab, and browsers that only allow notifications from a service worker (eg. Chrome on Android)
  don't show them.
