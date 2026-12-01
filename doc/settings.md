# Settings

The **Settings** button in the toolbar opens the global settings. They apply to every task and conversation, and
to every browser: they're stored by the backend, not in the browser.

## The dialog

The dialog works like macOS Settings:

- A sidebar on the left lists its pages; clicking one shows it on the right. It always opens on **General**.
  - **General**: the settings below, and whether this browser shows notifications.
  - **Plugins**: enable or disable each plugin, see [plugins.md](plugins.md).
  - Below that a page for each enabled plugin that has settings (eg. **WebHare**), built from what the plugin
    describes. When the plugin is disabled (here or in another browser) while its page is shown, the dialog goes
    back to General.
- Every change applies (and is stored) right away. There is no OK or Cancel: the ✕ button or Esc just closes the
  dialog. When storing a change fails, the page shows the error.

## Storage

- They're stored in `~/.hooivork/settings.yml` (see [storage.md](storage.md)). The backend writes this file; unlike
  `config.yml`, you don't edit it yourself.
- A change applies right away, without a restart. The backend pushes the new settings to every connected browser
  (the `settings` WebSocket message), so other open browser tabs switch along.
- A setting that is missing from the file, or has an unknown value, has its default. Saving an invalid value is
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
