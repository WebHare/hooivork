# Hooivork for VS Code

Shows the [Hooivork](https://github.com/WebHare/hooivork) workspace of this window in a view: its Claude
conversations, its todo list and the chat with the message box. It talks to the Hooivork that runs on this machine,
the same one as the browser, so everything you do here shows up there too.

Hooivork installs this extension itself when you use **Open in VS Code** (unless you turned that off on the VS Code
page of Hooivork's settings). A window opened that way is recognised as its workspace; in other windows, choose the
workspace with **Hooivork: Choose Workspace…**.

## Settings

- `hooivork.home`: Hooivork's data folder. Empty: `$HOOIVORK_HOME`, or else `~/.hooivork`
- `hooivork.notifications`: show a notification when a conversation of this window's workspace wants you
