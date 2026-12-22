# Frequently asked questions

Questions users run into, with where to look. Add a question when the answer isn't obvious from the UI.

## Why doesn't the dock icon show how many conversations wait for me?

The number of conversations waiting for you shows in the title ("(3) Hooivork") and, where possible, as a badge on
the app's icon in the dock or taskbar (see "The waiting count" in [ui.md](ui.md)). When the title shows the number
but the icon doesn't:

- **In the Electron app (macOS):** macOS only shows an app's badge if the app may show notifications. Open System
  Settings > Notifications > Hooivork, allow notifications and make sure Badges is on. Electron can't set the badge
  without that permission, and macOS doesn't report an error. The app only gets an entry there after it showed a
  notification once: turn notifications on in Hooivork's Settings and use **Send a test notification**.
- **In a browser:** only Hooivork installed as an app in a Chromium-based browser (Chrome, Edge, ...) gets a badge on
  its icon. A plain browser tab, Safari and Firefox only show the number in the title and on the favicon. On macOS
  the installed app needs notification permission for its badge too (System Settings > Notifications).
