# The user interface

## Layout

The window has three columns: the workspaces, the conversations of the selected workspace with the workspace's todo
list below them, and the selected conversation (its chat log). The borders between the parts can be
dragged; their sizes are remembered in the browser. Tabs above the selected conversation switch between its
**Chat**, the **Changes** of the workspace's folders (for a Claude conversation, see "Folders and changes") and,
while the conversation's browser is open, its **Browser** (see [browser.md](browser.md)). Which tab is shown is kept
per conversation while the page is loaded; it starts on the chat.

Each workspace keeps its own selected conversation: switching to another workspace and back selects the
conversation that was selected there before, also after reloading the page (it is remembered in the
browser). A remembered draft for a new conversation is only selected again if it still holds a message; an empty
one went away when you left it. If the remembered conversation no longer exists, none is selected.

### On a phone

On a narrow screen (at most 700 pixels wide, eg. a paired phone, see "Remote access" in [settings.md](settings.md))
the three columns don't fit, so the browser UI shows one thing at a time. It follows the width right away, also when
a window is made narrower or a phone is turned.

- There are two views. The **lists**: the toolbar, the conversations of the selected workspace and its todo list
  below them. And the **chat**: the selected conversation, filling the screen.
- Tapping a conversation opens its chat, also the one that is already selected (there is no double tap to open a
  conversation in a window of its own). Starting a new conversation and clicking a notification open the chat too.
  A link to a conversation starts in its chat, any other start in the lists.
- Above the chat is one bar, instead of the toolbar: **‹** (back to the lists), the conversation's name (cut off
  when it doesn't fit) and the **view menu**.
- Left of the view menu, while the chat shows, a magnifying glass opens the find bar (see "Find in the conversation" in
  [conversations.md](conversations.md)).
- The view menu replaces the row of Chat, Changes and Browser tabs, which don't fit next to each other there. Its
  button shows the current view (Chat, Changes or Browser) and opens a menu with all of them, the current one with
  a ✓, the browser by its page title, and below the browser **Close the browser**. While a browser is open and
  another view is shown, the button has a 🌐, as there is no Browser tab to tell. Any number of views fits. It is
  only there when the conversation has more views than the chat.
- The message box has the short placeholder "Message Claude…", and its buttons and status line are larger, to tap.
  With several Claude accounts the status line leaves out the account's title (the usage popup has it).
- The workspaces column is always collapsed: the workspace is chosen with the pulldown above the conversations.
- The lists have no toolbar. Left of the workspace pulldown is a **☰** button with a menu of what the toolbar's
  buttons do: New workspace, New conversation, the plugins' toolbar actions, Properties…, Delete workspace and,
  below a line, Settings. The items that need a workspace are disabled without one. The update indicator (only on
  the computer Hooivork runs on) and "Disconnected…" show right of the pulldown.
- Without any workspace the welcome page shows, with the toolbar above it (wrapped onto more rows when it doesn't
  fit), as there is no pulldown then.
- The conversation list shows narrower columns. Their widths are remembered apart from the wide layout's (as
  `conversations-compact`).
- The Changes tab puts the changed files above the diff instead of next to it.
- Dialogs fill the screen. The Settings dialog shows its pages as one row that scrolls sideways, with the current
  page scrolled into view, and tables such as the addresses of Remote access put each row's parts below each other.
- Text is a little larger, buttons are large enough to tap, and text fields use 16 pixel text, as iOS zooms in on
  anything smaller. The page is as high as the visible part of the screen (`100dvh`), so the message box stays
  above the browser's own bars.
- What isn't adapted yet: the Browser tab of a conversation and dragging borders are as on a wide screen.

It is off in the VS Code extension's view, which shares the styles but is often narrow by itself. `narrow.ts` decides:
`enablePhoneLayout()` (called by the browser UI's `main.tsx` only) sets the class `phone` on `<html>` while the
screen is narrow, which the styles in `app.css` hang on (`html.phone …`), and `useNarrowScreen()` tells components.

### Light and dark

The UI is light or dark as the OS (or the browser) prefers (`prefers-color-scheme`), and switches along right
away when that changes, without a reload. There is no setting of its own. Both look the same apart from their
colours; status colours (working, question, blocked, the usage meter, diffs) keep their meaning, adjusted to stay
readable on a dark background. The browser's own controls (scrollbars, checkboxes,
dialogs) follow along through `color-scheme`. In CSS every colour is a `light-dark()` pair; colours used in several
places are variables in `:root` of `app.css` (`--text`, `--surface`, `--control`, `--popover`, `--bar`,
`--border`, `--accent`, ...). Add new colours the same way, never as a single fixed colour.

Below a chat is the message box. Its footer has the 📎 button to attach files (see "Images and files in the
message box" below) and two pulldowns, the permission mode and the model, with Send on the
right and the usage meter left of it (Claude's plan limits, see [usage.md](usage.md)). For a Claude conversation the
context meter comes before that: how full its context is and how long its prompt cache stays warm (see "Context and
prompt cache" in [conversations.md](conversations.md)). Once that cache has expired, an overlay covers the message box
(not its footer) until you dismiss it, so you don't send a message that writes the whole context to the cache again.
Its buttons: write a message anyway, resume after a summary (`/resume-after-summary`), or archive the conversation. With a Claude conversation selected they are that conversation's settings and change it right away; with no
conversation selected they are the defaults for new conversations. See "Permission mode and model" and "Starting a
conversation" in [conversations.md](conversations.md).

The message box grows with what you type, from its four lines up to 30% of the height of the conversation pane, and
then scrolls (`autogrow.ts`). Dragging its corner sizes it by hand until you type again.

**Escape** in the message box stops the conversation's running turn, the same as Stop in the conversation list (see
"Stop" in [conversations.md](conversations.md)). Escape does nothing there when no turn runs. Escape in a dialog or a menu
is unchanged.

### Copying text

Text you copy anywhere in the UI (also in the VS Code extension) never carries Hooivork's looks: no colours, backgrounds
or fonts, so what you copy in dark mode isn't pasted as a dark area with light text. Its structure stays: paragraphs,
lists, tables, links, bold and code are pasted as such in a program that supports them, in that program's own style.
Line breaks and spaces stay as you see them, and what isn't visible (eg. the inside of a collapsed tool call) or isn't
text (buttons, icons) isn't copied. The plain text is what the browser makes of the selection. See
`copywithoutcolors.ts`. Text fields are left to the browser, which copies plain text from them.

### The waiting count

The browser tab shows how many conversations, across all workspaces, wait for you. So you can see that
something needs you while you work in another tab.

- **What counts.** A conversation that has to be resumed, needs your input (a permission request), has a question
  or is Unblocked (a blocker was resolved or stopped, see "Blockers" in [conversations.md](conversations.md)), and
  an unread one (its turn or command ended since you last looked) unless it is working again. Archived ones
  don't count. The backend reports the number per workspace (`waiting` in `listWorkspaces`), the browser adds them up.
- **The title** starts with the number, eg. "(3) Hooivork", and is just "Hooivork" when nothing waits. The number
  goes first so it stays visible when the tab is narrow.
- **The favicon** gets a red badge with the number in its top right corner ("9+" above 9), drawn on the icon in
  the browser. With nothing waiting it is the plain icon again.
- **An installed app** (Hooivork added as an app, in a Chromium-based browser) also shows the number on its dock or
  taskbar icon. Other browsers don't support that and only show the title and favicon.
- **The Electron app** (see [electron.md](electron.md)) shows it on its dock icon too, through its preload
  (`hooivorkElectron.setBadgeCount`), as Electron doesn't have the browsers' `navigator.setAppBadge`. On macOS
  the badge only shows when Hooivork may show notifications, see [faq.md](faq.md).
- It updates whenever the workspace list does, so in every open browser tab.

### The message box

Below the chat (`components/MessageBox.tsx`), the same on a wide screen, on a phone and in the VS Code view. It must
take as little height as it can, so the chat gets the room:

- **One box** holds 📎 (attach files), the text and **↑** (Send). The box is the field: the text area has no border
  of its own, and the box gets the accent colour while the focus is in it.
- **The text grows.** It starts at one line (two when the placeholder needs them) and grows with what you type, up to
  30% of the height of the pane, after which it scrolls (`autogrow.ts`). It can also be dragged larger by its corner.
  The buttons stay at the bottom of the box.
- **The status line** below the box is a single line of small text. On the left the permission mode and the model
  (see "Permission mode and model" in [conversations.md](conversations.md)), each shown as plain text with a ⌄:
  clicking or tapping it opens the pulldown right away (the system's own picker on a phone). Without a selected
  conversation "for new conversations" follows. On the right the context meter and the usage meter, as a bar and
  numbers without a pill around them; clicking one opens its popup. When the line doesn't fit, the mode, model and
  hint are cut off, the meters are not.
- The overlay for an expired prompt cache covers the text only, and makes the box higher while it shows.

### Images and files in the message box

You can send images along with a message, eg. a screenshot, and any other file, eg. a PDF, a log or a spreadsheet.
The message box (`components/PromptInput.tsx`) takes them in three ways:

- **Pasting** (Cmd+V) an image, eg. a screenshot copied to the clipboard, or a file copied in the Finder. Pasting
  text still pastes the text.
- **Dropping** files onto it. While files are dragged over it, the box is outlined.
- The **📎** button ("Attach files") at the left of the footer below it, which opens the browser's file chooser:
  you can choose several files at once. It is disabled without a workspace, and while the overlay for an expired
  prompt cache covers the message box.

What Claude takes as an image is sent as one, so Claude sees it right away: PNG, JPEG, GIF and WebP images of at
most 5 MB, at most 10 per message. Anything else is sent as a **file** (also a larger image, an image of another
type such as SVG, or an 11th image): Hooivork stores a copy with the conversation and tells Claude its path, so
Claude reads it when it needs it (see "Files in a message" in [conversations.md](conversations.md)). At most 20
files per message, of at most 10 MB each and 25 MB together. What doesn't fit is refused with a message below the
box (click it to hide it), the rest is still added.

They are listed below the text. An image has a small thumbnail and its name: the file's name, or "Screenshot 1.png",
"Screenshot 2.png", ... for a pasted image that has no name of its own (the browser calls those `image.png`). A file
has 📎, its name and its size; hovering it tells what sending does with it.

- Clicking an image's name shows the image, large, in a popover over everything else. Clicking another one shows
  that one instead. Clicking the image or outside it, or Escape, closes it. A file has no preview.
- The **×** after the name removes the image or file.
- A message may be only images or files, without text: Send is enabled as soon as there is text, an image or a file.
- They belong to the message being written, like its text: they stay with the draft of their conversation
  (see "Drafts" below), and sending clears them.

A message from another conversation that you **attached** (with Attach on its card above the message box) is listed
there too, as 📨 Message from *conversation*, "(edited)" if you edited it; hovering it shows its text. Its **×** takes
it back: it is a card again. It goes along with your message, below your text (see "Messages between conversations"
in [conversations.md](conversations.md)). A message may be only such attached messages: Send is enabled then too. The
backend keeps that it is attached, not the draft, so it stays attached across a reload.

### Drafts

What you type in the message box is a draft that belongs to the selected conversation, or to one of the
workspace's **drafts for new conversations** (the rows Draft #1, Draft #2, …): the message that will start a new
conversation in it (see "Starting a conversation" in [conversations.md](conversations.md)). Each has its own. A
workspace can have any number of drafts for new conversations; the backend stores each under an id of its own,
`new-` and 12 hex digits, with its number and when it was made. Those 12 hex digits are the id of the
conversation it becomes when it is sent, so a link to the draft leads to the conversation afterwards (see "Links to
conversations" below).

A draft for a new conversation can have a **title** (made by `hooivork run --draft --title`, see "Macros" in
[settings.md](settings.md)). Its row shows the title instead of Draft #<number>, and the conversation it starts gets
it as its name, as if you had typed it in its settings: Claude doesn't replace it. A name given when it is sent wins.
The title can't be changed in the UI, and saving the draft keeps it.

- **Switching** to another conversation or workspace keeps the draft of the one you leave and shows the draft of
  the one you go to (an empty box if it has none). Switching back shows your text again, with the selection or
  cursor position it had.
- **Saved by the backend**, in the workspace's folder (`drafts.json`, see [storage.md](storage.md)), so a draft
  survives a reload, closing the browser, or a crash. The browser saves it a moment (¾ s) after you stop typing or
  moving the cursor, right away when you switch or the tab is hidden, and while the page goes away: closing or
  reloading it, also when Vite reloads it during development (browsers send at most 64 KB at that moment; a larger
  draft was saved at the previous pause). When Vite hot-replaces the code, the page keeps its
  drafts. If the backend can't be reached, the browser tries again every few seconds.
- **Cancelling** a message you sent while Claude works (the ✕ on its queued bubble, see "Sending a message while
  Claude works" in [conversations.md](conversations.md)) puts it back in that conversation's draft: its text below
  what is there already (separated by an empty line), its images and files added to the attached ones, the cursor
  at the end.
  If Claude has already read it, an error says so and the draft stays as it is.
- **Status**: while the draft of a conversation that is Done, Dismissed or Not started has text (not only
  whitespace), the conversation's status is **Draft**, like a Draft #<number> row, and so is its workspace's (unless
  something more urgent). Sending the message, or clearing the message box, makes it Done, Dismissed or Not started
  again. The backend goes by the saved draft, so the status follows a moment (¾ s) after you type.
- **Sending** the message clears the draft. In an existing conversation the message box empties right away, before the
  backend has the message. If the backend refuses it or can't be reached, the message comes back with its images and
  files, above what you typed meanwhile, and the error bar says why. Until the backend has it, you can type the next
  message but not send it. Starting a new conversation from the workspace's draft clears that
  draft, and the new conversation starts without one.
  While a message is being sent, until the backend has queued it (or refused it), Send is disabled and the send key
  does nothing for that draft, so a slow backend can't get the same message twice by a double click or key press.
  The other conversations' message boxes can still send. Should the same draft for a new conversation be sent again
  before the first send has finished anyway (eg. from another browser), that starts a conversation of its own, with an
  id of its own: a draft's conversation id is only ever given to one conversation.
- **Images and files** pasted or dropped into a draft stay with it while the page is open, but aren't saved: after
  a reload only the text is back.
- **Files attached by Claude** (to a draft for a new conversation it made with `draft_new_conversation`, see
  [conversations.md](conversations.md)) are listed below the text like images, as 📎 and their name and size. They
  are kept by the backend (see [storage.md](storage.md)), so they are back after a reload. Hovering one tells what
  happens with it; its × removes it from the draft (and deletes its copy). Such a draft stays while its text is
  empty, and Send is enabled with only files. Discarding the draft asks first, and deletes the files with it.
- A conversation that **moves** to another workspace takes its draft along; removing it, or deleting the
  workspace, deletes its drafts.
- Drafts are per workspace on the backend, not per browser: a browser fetches a workspace's drafts the first time
  you select it. Two browser tabs typing in the same draft at once overwrite each other's (the last save wins).
- **Without a workspace** (none selected yet, or the one remembered in the browser no longer exists) the message
  box is disabled, with "Select a workspace first" as its placeholder: there's nothing for a message to go to.

The « button above the workspaces collapses their column, to give the other two more room. A pulldown with the
names of the workspaces then appears above the conversations, with a » button that shows the column again.
Choosing a workspace in the pulldown selects it just like clicking it in the list: the conversations and todo list
are those of that workspace. Choosing **All workspaces** lists the conversations of every workspace,
newest first, with a Workspace column. Selecting one of them also selects its workspace, so the todo list, the
toolbar buttons and the folder above the list are those of the conversation's workspace, while the list keeps
showing all of them. Showing the workspaces column again (») goes back to the conversations of the selected
workspace. Whether the column is collapsed, and whether the pulldown is on All workspaces, are remembered in the
browser.

### File references in the chat

Claude refers to files as Markdown links with a path relative to the conversation's working folder (Hooivork's
tool instructions ask it to, see `toolInstructions` in `tools.ts`), eg.
`[siterequest.ts:269](whtree/jssdk/router/src/siterequest.ts#L269)`. The chat makes those clickable.

**Resolving** (`src/server/filelinks.ts`, a markdown-it rule used for the chat items, the streaming text and the
chat log):

- A link without a scheme is a file reference. Its line may be given as `#L269` or `#L269-L280` (GitHub's style) or
  as `:269` after the path.
- A relative path is tried against the conversation's work folders in turn: the folder it runs in, then the
  workspace's folders. An absolute path (or `~/…`) must be in one of them. Symlinks are followed, and the file they
  lead to must be in a work folder too.
- Found: the link gets the absolute path and line (`data-file`, `data-line`, `data-end-line`), the full path as its
  tooltip, and as its href the editor's URL (`vscode://file/<path>:<line>`, for where the UI doesn't handle the
  click, eg. the chat log).
- Not found, or outside the work folders: it isn't a link anymore (no href, so it can't navigate the page or the VS
  Code webview), and its tooltip says why.
- Inline code that is the path of a file in the work folders (`src/main.ts`, `src/main.ts:12`, `README.md` in the
  folder's root) becomes a link as well. A bare file name in a subfolder (`siterequest.ts`) isn't found that way:
  that would need a search.

The line numbers in the diff of an edit call are file links too (see "Diffs of edits" in
[conversations.md](conversations.md)), with the class `file-link--editor`: clicking one always opens the file at
that line in the editor (when there is one), never the inline viewer, and their context menu has no "View here".

**Clicking** a file link in the browser opens the **inline viewer** inside the message (`chat/fileviewer.ts`):

- It appears right below the line with the link, at the message's width, with an arrow pointing at the link. The
  rest of the paragraph continues below it, so the line isn't broken: the text after the link is measured to find
  where the browser wraps the line, and the viewer is inserted there as a block (splitting the inline elements it
  is in, so it takes over none of their style). A link in a table cell gets the viewer below the table.
- Its bar has the path (relative to its work folder, the file name in bold, then the line), **File** / **Changes**,
  **Open in editor** and ✕. The mode last chosen is used for the next viewer.
- **File** shows the file with line numbers, the referenced line (or range) highlighted and scrolled to a third of
  the height. **Changes** shows its uncommitted changes, or if it has none the last commit that changed it, or for a
  file git doesn't track the whole file as new; the footer says which. The code has a maximum height and scrolls by
  itself.
- Esc (with the focus in the chat or the viewer), ✕, or clicking the link again closes it. One viewer is open at a
  time: clicking another link moves it there. Closing puts the message's HTML back exactly as it was.
- When the message gets narrower or wider the line wraps elsewhere, so the viewer is placed again (it keeps its
  scroll position). When the message's HTML is replaced (eg. a fetched transcript changed it), the viewer is put back
  at the same reference (the n-th file link of the same chat item).
- Not in the text that is still streaming in (it changes ten times a second): a click there opens the editor (without
  an editor it does nothing).
- Cmd/Ctrl+click opens the file in the editor instead (without an editor it opens the viewer, like a plain click).

**The context menu** of a file link: **View here** (or **Close the viewer**), **Open in editor**, **Copy path**
(with `:line`), and **Copy GitHub link** / **Copy GitLab link** when the file's repository has a remote (`origin`,
else the first one): a permalink to the file at the current commit, with the line(s). Hosts other than github.com
are assumed to be GitLab.

**Show in Finder** (Show in Explorer on Windows, Show in folder elsewhere, where it opens the file's folder) is in
that menu too when the page comes from a backend on the same machine: the browser on localhost/127.0.0.1, or the
Electron app. The backend shows the file selected in its file manager (`open -R` on macOS), so from another machine
it would show up on the wrong screen and the item is left out (also in VS Code, which has its own Reveal). Like the
viewer it only does this for files in the work folders.

**Open in editor** in the browser opens the URL of an editor that a plugin adds (eg. VS Code's `vscode://file/…` or
Nova's, see "Editors" in [plugins.md](plugins.md)), which the operating system hands to that editor: the one chosen
with `editor` in [settings.md](settings.md), or the only one. Without an enabled plugin that adds an editor there is
no Open in editor: the context menu and the viewer's bar leave it out, and they follow right away when a plugin is
enabled or disabled (a viewer that is open keeps what it had). In the VS Code extension the extension opens the file
itself (see [vscode-extension.md](vscode-extension.md)), so Open in editor is always there, whatever the plugins.

**Reading files** goes through the API calls `getFileView`, `getFileDiff` and `getFileWebLink` (`api.ts`), which
only read inside the conversation's work folders: anyone with the access token could otherwise read any file on the
machine.

- The path must be absolute; its real path (symlinks and `..` resolved) must be inside the real path of one of the
  work folders, and be a file.
- Files over 2 MB, and binary files (a NUL byte in the first 8000 bytes, as git decides), aren't shown. Of a file
  with more than 5000 lines the 5000 around the referenced line are sent.
- Diffs run `git` in the file's folder (without external diff tools or text conversion), and send at most 5000
  lines.
- The work folders are resolved once a minute at most (a plugin may run a command to resolve a folder).

### Links to conversations

Every workspace and conversation has a link of its own, which opens Hooivork with it selected. The address bar
always shows the link of the selection, so you can copy it, bookmark it or paste it into a chat.

**Copy link**, in the context menu of a workspace, a conversation and a draft for a new conversation,
copies its full link to the clipboard, without having to select it first. In the VS Code extension, which has no
address bar, it is the way to get a link: it points to the backend the view talks to.

- **The format** is a hash after Hooivork's own address (`src/shared/links.ts`):
  `http://127.0.0.1:7775/#!/workspace/<workspace id>/conversation/<conversation id>`, or
  `#!/workspace/<workspace id>` for a workspace without a selected conversation. The ids are Hooivork's own: the
  workspace's UUID and the conversation's 12 hex digits in `workspaces.yml` (see [storage.md](storage.md)), not
  Claude's session id.
- **A spot in a conversation.** A link to a conversation can lead to one item in its chat:
  `…/conversation/<conversation id>/item/<anchor>`, where the anchor is the id of a tool call (`toolu_…`, which
  stays the same) or a chat item's key (`<transcript entry id>-<block index>`). Following it selects the
  conversation, scrolls its chat to that item (drawing the chat down to it if it is further up than what was drawn,
  and opening its group of tool calls if it is in one), and outlines it for a moment. The hash then drops the anchor, as it shows the selection. If the item isn't there (eg. the
  transcript was compacted), the conversation just opens. The todo list's properties dialog
  links this way to the tool call that added or completed an item.
- **A draft for a new conversation** has a link as well: with the conversation id it will get, the hex digits of
  its draft id (see "Drafts" above). Before it's sent the link selects the draft; sending it starts the
  conversation under that id, so the hash stays the same and the link now opens the conversation. Claude gets the
  link of a draft it makes with `draft_new_conversation`, so it can link it right away. If another conversation
  already has that id (the drafts of older versions all had the same one), the conversation gets a new id and the
  draft's link leads only to its workspace.
- **Opening a link**, or changing the hash while Hooivork is open (typing it, Back and Forward, a link in the
  chat), selects that workspace and conversation, instead of the ones remembered in the browser. The backend
  checks the link first (`resolveConversationLink`):
  - An **archived** conversation opens read-only (see "Archiving conversations" below). It is listed,
    greyed out, while it is selected, also when archived ones are hidden.
  - A conversation that **moved** to another workspace opens there, and the hash is corrected.
  - A conversation that **no longer exists** (nor a draft that becomes it) leaves its workspace selected, without a conversation; a workspace
    that no longer exists leaves the selection as it was (on opening the page: the one remembered in the browser).
    The error bar says what wasn't found, and the hash is corrected. Something after `#` that isn't such a link
    is ignored.
- **History.** Selecting another conversation, or another workspace, adds an entry to the browser's history
  (`history.pushState`), so Back goes back to what you looked at before, like in a mail program. Only filling in
  the hash replaces the current entry (`history.replaceState`): when the page is opened without one, when a
  conversation gets selected in a workspace where none was, when no
  workspace is selected anymore (it was deleted), and when a link is corrected. Following a link adds no entry of
  its own beyond the one the browser made for the new hash.
- **Logging in.** The URL Hooivork prints at startup (`/?token=…`) may get a hash too: the backend stores the
  token in the cookie and redirects to `/`, and browsers keep the hash across that redirect, so
  `/?token=…#!/workspace/…` logs in and opens the conversation.
- **Links in the chat.** Clicking a link in a chat message (or the text streaming in) to this Hooivork with such a
  hash selects the conversation in the same tab, instead of following the link. Hooivork's own address counts in
  any of its loopback forms (`127.0.0.1`, `localhost`, `[::1]`) with the same port, and a bare `#!/…` link too.
  With Cmd, Ctrl or Shift the browser opens it in a new tab or window as usual. A link to another Hooivork (another
  port) is an ordinary link. Claude finds conversations and gets their links with its `list_conversations` tool
  (see [conversations.md](conversations.md)), and is told to write them as Markdown links.
- **The VS Code extension** shows one workspace and has no address bar: the hash isn't used there. A link in its
  chat to a conversation of its own workspace selects it in the view; one to another workspace opens in the
  browser (see [vscode-extension.md](vscode-extension.md)).

### The update indicator

Left of the **Settings** button the toolbar shows how Hooivork's own git checkout (the folder it runs from) compares
to its main branch. It is only shown when Hooivork runs from a git checkout of its own: not when it is installed
from npm, nor when its folder is just a folder inside some other repository. (What to show then is still to be
decided.) It is also left out in a browser on another device (one that didn't reach Hooivork on a loopback address,
eg. a paired phone, see `src/client/local.ts`): it is about a checkout on the computer Hooivork runs on, which
you'd act on there. It shows one of these, checked in this order:

| Label | When |
|---|---|
| **Updates available** | The main branch (`origin/main`, else `origin/master`, else the main branch of another remote) has commits that the checkout doesn't have: it is behind main, or on a branch that is behind main. Also when there are local changes too |
| **Dirty** | No updates, but there are uncommitted changes (also new, untracked files) |
| **Unmerged** | No updates and everything is committed, but the checkout has commits that aren't on the main branch of any remote yet: they need an automerge or a pull request |
| **Up-to-date** | None of these |

Merge commits that bring nothing new don't count as updates: when all commits the checkout lacks are merge commits,
and the main branch has the same files as the commit the checkout shares with it. That is what's left after a pull
request with the checkout's own commits was merged (eg. by an automerge on GitHub, which can't fast-forward), so it
then says Up-to-date (or Dirty or Unmerged) and the popup doesn't list those merge commits.

Without any main branch it can't tell whether there are updates, and only says Dirty or Up-to-date.

Clicking it opens a popup with the details: what the state means, the folder, the branch and commit, the origin, the
branch it compares with, when it was fetched last (and why that failed, if it did), the commits on the main branch
that the checkout lacks, its commits that aren't on a main branch, and its uncommitted changes (at most 20 of each,
with the total). Opening the popup or **Check now** looks again right away. Escape or clicking elsewhere closes it.

The backend (`updates.ts`) looks at the checkout every minute and pushes the status to the browsers when it
changed. It doesn't fetch, except when the checkout's `origin` is GitHub's `WebHare/hooivork` (over HTTPS or SSH):
then it fetches `main` into `origin/main` every 30 minutes (and when you open the popup, at most once a minute), from
the public HTTPS URL `https://github.com/WebHare/hooivork.git`, also when the checkout uses SSH. It never asks for a
password: credential helpers, askpass programs and terminal prompts are turned off, so the fetch simply fails (shown
in the popup) when that repository isn't public. A checkout of any other origin compares with what was fetched last
by hand.

## Folders and changes

For a Claude conversation, the **Changes** tab (next to the Chat tab, above the conversation) shows two columns:

- **Left:** on top the **folder list**, every folder of the workspace with its path (a path in the user's home folder
  starts with `~` instead of the home folder; a path that doesn't fit leaves out whole folders in the middle, eg.
  `~/projects/…/addons/webharedev_jsbridge`, so its last part stays visible; hovering shows the full path), the
  primary one first, and the work locations Claude listed for the selected conversation (see "Work locations" above), so its worktrees
  show there too. A folder that can't be resolved (eg. its plugin is disabled) shows its error, and a worktree that is gone says
  so. A folder of the workspace that isn't a git checkout itself but has checkouts directly inside it (eg. a folder of
  modules that are each a repository) is listed as those checkouts instead, in alphabetical order; only one level deep
  is looked at, and hidden folders are skipped. The **context menu** of a folder has **Add folder…** (see "Work locations"), and for a worktree **Forget**. Below it the **commit list** and then the **changed files** of the selected entry of that list, when the folder
  is a git checkout.
- **Right:** the **diff** of the selected changed file.

The changes are only fetched while the tab is shown. Switching to another tab doesn't forget the selection. The
message box stays below the tabs, so you can talk to Claude while you look at the changes.

The resizers between the columns are remembered in the browser, like the other layouts. A folder that isn't a git checkout shows "This folder isn't a git checkout" where the changed files would be,
and no diff. Before a folder is selected, the folder list says "Select a folder". The list follows the workspace: when Claude lists a worktree, it shows up.

A **git checkout** is a folder with a `.git` (a worktree has one too). Its **commit list** shows, newest on top:

- **Unstaged changes**, when there are changes in the working tree or new files that aren't added yet;
- **Staged changes**, when there are changes in the index (added with `git add`, not committed yet);
- the **commits** from `HEAD` back to where its branch left `origin/main` (or `origin/master` when there is no
  `origin/main`), so the commits of the branch's own work, newest first. Each shows its short id, its subject and its
  day. The commit that the branch left from is not listed. Without such a remote branch, or with no commit yet, no
  commits are listed.

Selecting an entry shows its changed files below the list, with git's status letters (`M` modified, `A` added, `D`
deleted, `R` renamed, `??` new and not yet added). For the unstaged and staged changes, the diff is the selected file's
change in that group (the working tree against the index, or the index against the last commit); for a commit, the
diff is the file's change in that commit. A new file shows as added, a renamed one as a rename, and a file with no
commit yet shows as added too. A diff over 1 MB is cut. The changes are read, never changed: Hooivork doesn't stage,
commit, or revert anything.

The entry shown is the one remembered for the folder (see below); without one, the top entry is shown. The commit list
is fetched again with the other changes (see below), so a new commit or a new change shows up.

Selecting a folder in the list selects it for the workspace. Selecting an entry of the commit list selects it for that
folder, and selecting a changed file selects it within the entry. The folder, the commit list entry and the selected
file are remembered per workspace, in the browser (like the selected conversation). Selecting the workspace again
selects them. If the remembered folder is gone, the primary folder is selected; the entry and the file are only
remembered together with their folder. Selecting a folder or an entry clears the selected file.

The changes are fetched again (the commit list, the list of files and the selected file's diff):

- when the folder or the selected file changes;
- after each tool use of the conversation, when its transcript changes (Claude's tool results come back);
- when Claude waits for you (a question, a permission request), and when its turn ends.

Selecting a conversation fetches them once: the first live state of its chat (which comes right after) is where it
starts, not a change (`src/client/changeskey.ts`).

The diff is only sent again when the file changed: its version is its git status and its modification time. A refresh
without a change keeps the diff on screen as it is, so it doesn't flash.

Changes made outside Claude's conversation (eg. in your editor) show after the next of those moments, or after you
select the folder again. They aren't watched.

## Lists

All lists (workspaces, conversations and todo items) behave the same. They are built on React Aria's `Table`
(`react-aria-components`) by `src/client/components/Grid.tsx`. A list can let its rows be dragged and accept drops
on its rows (React Aria's `useDragAndDrop`); the conversation list and the workspace list use that to move a
conversation, see "Moving a conversation" below.

- **One selected row.** Clicking a row selects it, and so does moving to it with the keyboard. With touch (a
  tablet), a tap selects the row too, and a double tap opens it like a double click. A long press can drag the row
  (in the conversation list). React Aria's own touch behaviour (a tap opens the row, a long press selects) is not
  used, so touch and mouse work the same. The selection stays on
  the same workspace or conversation when the list is sorted again (eg. because a workspace was updated).
- **Focus.** The selected row is blue while the list has the keyboard focus, and grey when it doesn't, so you can
  see which list the keyboard works on.
- **Keyboard.** The arrow keys, Page Up/Down and Home/End move from row to row, and typing the start of a row's
  text jumps to it. Enter opens the selected row (the workspace's properties, the conversation's settings), as does
  a double click. In a list you can edit in (the todo list), Enter or F2 edits the cell instead: Enter or Tab saves,
  Escape cancels, clicking elsewhere saves. Typing doesn't start editing. Arrow Up from the first row reaches the
  column headers, where Enter sorts and the arrow keys move between them.
- **Sorting.** Clicking a column header sorts the list on that column, ascending (▲). Clicking it again sorts
  descending (▼), and a third click goes back to the list's own order: the workspaces and conversations newest
  first, the todo items in the order they were added. The workspaces and the conversations start in their own
  order (the workspaces last updated first, the conversations newest started first). Each list remembers its
  sorting in the browser.
- **Your own order.** While the workspace list or the conversation list is in its own order (not sorted on a
  column), you can drag a row between two others to put it there; a line shows where it goes. From then on the list
  keeps the order you gave it: an updated workspace or a conversation with a new message no longer moves up. What is
  added later (a new workspace or conversation, or a conversation moved here from another workspace) comes first,
  newest on top, above the ones you ordered. Items the list doesn't show (archived ones that are hidden) keep their
  places between the others. **Reset order** in the context menu of the white space below the rows (only there while
  the list has an order of your own) goes back to the list's own order. The order is stored by the backend (see
  `position` in [storage.md](storage.md)), so it is the same in every browser and in the VS Code extension; sorting on
  a column is still per browser and only hides it until you go back to the list's own order. Each workspace has its
  own order of conversations. With **All workspaces** listed, and in an archived workspace, the conversations can't
  be dragged into another order.
- **Columns** can be resized by dragging the edge of their header (or with the keyboard: focus the edge, Enter,
  then the arrow keys). Each list remembers its column widths in the browser. A column keeps its width when the
  content changes; only you change it. Columns can't be moved.
- **Filling the width.** A list always fills the width of its column: one column stretches to take the space the
  others leave (Workspace, Conversation, and Todo in the todo list). The width you give that column is its minimum:
  when the list is narrower than all columns together, it scrolls sideways instead of shrinking it further. Resizing
  another column takes its space from, or gives it to, the stretching column. Resizing the stretching column itself
  moves the border with the column after it: making it wider takes the space from that column (down to its
  minimum), making it narrower first undoes the sideways scrolling and then gives the space to that column, so the
  drag always has a visible effect. Pressing the edge without moving changes nothing. Columns with short numbers or times (Todos in the
  workspace list, Last in the conversation list) are right-aligned, header included.
- **Full text on hover.** A name or status that doesn't fit its column is cut off; hovering it shows the whole text
  (the name of the conversation, workspace or the workspace column, and the status with its detail, eg.
  "Has a question: Which …").
- **Context menu.** Right click on a row, the context menu key or Shift+F10 open the row's menu, with the same
  actions as the buttons for it. The row is selected first. The arrow keys, Enter and Escape work in the menu.
  Actions that don't apply to the row are greyed out.
- **Context menu of the white space.** Right click below the rows (not on the header) of the workspace list shows
  **New workspace**, and in the conversation list **New conversation** (not while there is no workspace to add it to).
  Both also have **Reset order** while the list has an order of your own (see above).
- **The browser's own menu.** A right click with Ctrl+Shift held always shows the browser's own context menu instead
  of Hooivork's, anywhere in Hooivork (also in the VS Code extension), eg. to inspect an element when debugging.

**Keeping the lists fast.** The lists are fetched again on every change in the backend, which is often while Claude
works. With hundreds of conversations (and in **All workspaces**, those of every workspace) that must not hold up
typing, sending or switching:

- Only rows that changed are drawn again. A fetched row that is the same as before keeps its object (`reuserows.ts`),
  and `Grid` keeps the drawn row of each object. So what `Grid` gets must stay the same from render to render too: its
  columns, and stable callbacks (`stablecallback.ts`).
- The conversation list only draws the rows in view (`virtualized`, React Aria's `Virtualizer`), so the browser's
  find-in-page doesn't find the others. Its rows have a fixed height.
- All workspaces fetches the conversations with one API call (`listConversationsOf`), and selecting a conversation in
  it doesn't fetch them again.

The conversation list has the columns Conversation, Status and Last (and Workspace after the name when it lists all
workspaces). **Last** is how long ago the last message was, in a few characters: `now` (under a minute),
`5m`, `2h`, `3d`. It updates as time passes (every 30 seconds) and sorts on the time itself. Hovering it shows the
exact local date and time of that message, and when the conversation started. The last message is when you sent one, or when a turn ended. A conversation from before Hooivork stored this counts from
when it started, until its next message.

The menu of a draft for a new conversation: Discard… (removes the row and the message started in it, after asking if
there is one).

The workspace's menu: New conversation, the items the enabled plugins add (eg. Open in
VS Code, see [plugins.md](plugins.md)), Properties…, Delete…

The toolbar has a button for each plugin action that is marked for it, eg. **Open in VS Code**, while a workspace
is selected. Actions that only do something on the computer Hooivork runs on, as that one, are left out (also from
the workspace's context menu) on another device, see "Workspace actions" in [plugins.md](plugins.md).

The conversation's menu: Stop, Dismiss (see "Dismissing" in
[conversations.md](conversations.md)), Archive, Unarchive (see "Archiving conversations" below),
Copy link, Download log (see "The log in the workspace's folder" in conversations.md), Settings…,
Move to workspace…, Remove from workspace…

**Keys in the conversation list.** While the conversation list has the keyboard focus, **D** dismisses the selected
conversation and **A** archives it, just like Dismiss and Archive in its menu (which show these keys). They only work
when that menu item would (it isn't greyed out), not on a draft for a new conversation, not with Ctrl, Alt or Cmd
held, and not while the key repeats. When they act, the key doesn't also jump to a conversation whose name starts
with it (see "Keyboard" above); when they don't, it still does.

The todo item's menu: Edit, Mark as done/not done, Delete…, Properties…

## Workspaces

A workspace is a piece of work: a title, the folders it works in (much like a VS Code workspace), and its
conversations and todo list. Older versions called them *tasks*, first in the UI and later only in the
code.

- **New workspace** in the toolbar opens the workspace dialog to add one. There is no other way to add one: a
  workspace can't exist without a folder.
- **Properties** (the toolbar, the menu, Enter or a double click on the row) opens the same dialog for the selected
  workspace. Nothing is stored until OK, Cancel or Esc leaves everything as it was.
- **Archive** in the workspace's menu puts it away, like a conversation: it is then read-only and hidden. See
  "Archiving workspaces" below.
- **Delete** removes the workspace, after confirming: its running Claude turns are stopped and the logs
  of its conversations are deleted. Claude's own transcripts and the folders themselves are kept.
- **The list** shows the title, the status of its most urgent conversation and its open todos. The workspace
  updated last is on top, unless you dragged them into an order of your own (see "Lists"). The statuses, most urgent first: Resume, Needs your input, Has a question, Unread,
  Working, **Draft** (the workspace has a message started for a new conversation, a Draft #<number> row, or for a
  conversation that is Done, Dismissed or Not started), Background task,
  Error, Done, Not started. Draft is yours to finish, but doesn't count as waiting for you (it
  isn't in the count on the browser tab or the app icon). An archived workspace is listed as Archived, and only
  when **Show archived workspaces** below the list is ticked.

The dialog has the title, the Claude account and the folders. A title is required. Nothing is stored until OK.

**The Claude account** is only shown when there are other accounts than the default one (Settings > Accounts, see
"Accounts" in [settings.md](settings.md)). It chooses the account the workspace's new conversations run
with; the conversations it has stay with their account. Each option shows the account's title, its folder, and its
session and weekly usage (two small bars with their percentages), or "Not logged in". The closed selector shows the
chosen one the same way. It is a native select with `appearance: base-select` (a customizable select): in a browser
without it (eg. Firefox) it is a plain select whose options show the same as text.

### Welcome

While there are no workspaces (a new installation, or after deleting the last one), the chat pane shows a welcome
page instead of "Select a workspace". It goes away as soon as a workspace exists. It says:

- **Settings › Plugins**: a link that opens the Settings dialog on its Plugins page, to enable the software you work
  with.
- **Add a workspace**: a link that opens the New workspace dialog, like the toolbar button. And **set one up for your
  home folder**: the same dialog filled in with the title "Home" and your home folder as its only folder. You can
  still change it, nothing is stored until Add.
- **A warning when Claude probably can't start.** The backend (`getWelcome`, `checkClaude` in `claude.ts`) looks
  for the Claude Code executable the Agent SDK starts (the native binary in its package for this platform), runs
  its `auth status` with the environment conversations get, and warns when it is missing, can't be started, or
  isn't logged in, with what to do about it.

### Folders

- **The primary folder** is the first one, marked Primary. Claude conversations of the workspace start in it.
- **The other folders** are given to Claude as additional directories (`--add-dir`, the SDK's
  `additionalDirectories`), and Claude also reads the `CLAUDE.md` files in them (Hooivork sets
  `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1` for Claude Code).
- A folder is a plain folder (a path, `~` is the home folder) or a folder type a plugin adds, eg. "WebHare module"
  (see [plugins.md](plugins.md)). Each shows the path it resolves to, or why it can't be resolved.
- **Add folder…** opens the folder picker; its Add folder button (or Enter) adds the folder after the others. A
  workspace can't have the same folder twice. For a new workspace the picker is open right away, and the first
  folder gives the workspace its title (the last part of its path) when you haven't typed one.
- **Make primary** moves a folder to the front. New conversations start there; existing ones stay in
  the folder they started in (Claude keeps its transcripts per folder), and from their next turn get the new primary
  folder as one of the other folders.
- **Remove** takes a folder out of the workspace. The primary folder can't be removed directly: make another folder
  primary first. A workspace needs at least one folder. The files themselves are never touched.

Changes to the folders apply to the next turn of every conversation of the workspace: the other folders are
determined again each time a turn starts. A secondary folder that can't be resolved (eg. its plugin is disabled) is
left out; only a primary folder that can't be resolved stops a conversation from starting.

### Work locations

Claude often makes git checkouts of its own for a conversation's work, eg. with `git worktree add`, so it can work on
something without touching the primary folder. They belong to the **conversation** that made them, not to the
workspace: the folder list of a conversation (see "Folders and changes") shows them, after the workspace's folders, in
the order Claude listed them. The workspace's properties don't list them.

- Claude lists a checkout with its `add_work_location` tool right after it creates it (see
  [conversations.md](conversations.md)). Listing a checkout again only updates its branch; a folder inside a checkout
  lists the checkout itself.
- A checkout whose folder is gone (eg. the worktree was removed) stays listed, marked **The folder is gone**.
- **Add folder…** in the context menu of the folder list (of a folder, or of the white space below them) lists a
  checkout you pick by hand, with the same folder picker as the workspace's folders (a plain folder, or a folder type a
  plugin adds), in a dialog. It must be an absolute path of a git checkout: otherwise the picker says why, and nothing
  is listed. A checkout that is listed already only updates its branch. Not for a draft, which has no conversation yet.
- The **Forget** entry in the context menu of such a folder forgets it. Its folder is kept, and nothing on disk is
  changed (Hooivork never deletes a checkout; remove the worktree with git if you want it gone). It applies at once.
- Changing the work locations doesn't count as updating the workspace.
- Claude lists only git checkouts; anything else is refused with the reason. A checkout that was never listed isn't
  shown: the list is what Claude reported, not a scan of the folders.
- The list is stored in `workspaces.yml` with the conversation (see [storage.md](storage.md)). Work locations that
  an older version stored with the workspace are dropped.

Workspaces used to be shared sets of folders, managed in the settings dialog, that workspaces picked from. Reading such
such a file gives every workspace a copy of the folders of the shared workspace it used, see [storage.md](storage.md).

### Moving a conversation

A conversation can move to another workspace, eg. when it was started in the wrong one or the
work split off.

- **Dragging** a row of the conversation list onto a row of the workspace list moves it to that workspace. The row
  it would land on is outlined; dropping between rows, or on its own workspace, does nothing. It works from the
  All workspaces list too, but needs the workspaces column: with it collapsed, use the menu.
- **Move to workspace…** in the conversation's menu asks for the workspace in a dialog, so it also works with the
  keyboard and with the workspaces column collapsed. It is greyed out when there is no other workspace.
- Afterwards the workspace it went to is selected, with the moved conversation selected in it.
- **Not while it runs.** A Claude conversation can't move while a turn runs or Claude Code is kept for its
  background tasks: it works for the workspace it started in (Claude's
  todo tools, where the logs are written). The menu item is greyed out, the workspace list refuses the drop, and
  the API refuses with "stop it first". Stop it first, or wait until it's done.
- What moves: the conversation with everything Hooivork knows about it (its name, settings, status, unread, the
  question it has), and its log (`workspaces/<workspace id>/...`, see [storage.md](storage.md)). The
  log is written again, so its header names the new workspace. Both workspaces count it as
  an update (it moves to the top of the workspace list).
- It keeps its working folder: Claude keeps its transcripts per folder, so it goes on in the same session there. From
  its next turn on it gets the new workspace's folders as its other folders (see "Folders"), and its todo tools work
  on the new workspace's todo list.

The dialog is `src/client/components/WorkspaceDialog.tsx`; the API calls are `addWorkspace`, `updateWorkspace`, `getWorkspace` and
`resolveFolders` in `src/server/api.ts`.

### Archiving conversations

Archiving puts away a conversation you're done with, without removing it: it disappears from the list, but its chat
stays, and you can get it back.

- **Archive** in the conversation's menu (or **A** in the conversation list) archives it. Only a conversation that is Done or Dismissed can be
  archived. For others the item is greyed out, and the API refuses.
- **Claude** can archive or unarchive a conversation, in any workspace, with its `archive_conversation` tool, but
  only when you explicitly ask it to. Its own conversation is archived only once the turn ends well (see
  "Archiving" in [conversations.md](conversations.md)).
- **Hidden.** Archived conversations are left out of the conversation list, unless **Show archived
  conversations** in the footer of the list is ticked (its label tells how many there are). Ticked, they are listed
  greyed out, with the status Archived. The choice is remembered in the browser, for all workspaces, and applies to
  the All workspaces list too. Archiving the selected one while archived ones are hidden clears the selection.
- **Read-only.** An archived conversation shows its chat, but instead of the message box there is a line saying
  it is archived, with an Unarchive button. Nothing can be sent to it, its name, permission mode and model can't
  change (the settings dialog shows them read-only), and Stop and Dismiss are greyed out. The
  backend refuses all of these too, with "unarchive it first". It can still be moved to another workspace or removed.
- **Unarchive** (in the menu, or the button below the chat) makes it normal again: Done or Dismissed,
  as it was.
- It no longer counts for the workspace's status, and archiving marks it read.
- **A link** to an archived conversation (see "Links to conversations" above) opens it read-only, listed while it
  is selected even when archived ones are hidden.

### Archiving workspaces

Archiving puts away a workspace you're done with, the way a conversation is archived (see above): it disappears from
the workspaces list, and it is read-only along with everything in it. It is stored as `archived` (the date) on the
workspace in `workspaces.yml`.

- **Archive** in the workspace's menu archives it. That needs each of its conversations to be Done or Dismissed
  (conversations archived on their own don't count), and no drafts for new
  conversations waiting. Otherwise the item is greyed out, and the API refuses and says why.
- **Hidden.** Archived workspaces are left out of the workspaces list, unless **Show archived workspaces** below the
  list is ticked (its label tells how many there are). Ticked, they are listed greyed out, with the status Archived.
  The choice is remembered in the browser. It applies to the All workspaces list and to the workspace pulldown of a
  collapsed list too, where an archived workspace is marked "(archived)". A selected archived workspace (opened through
  a link) stays listed. Archiving the selected one while archived ones are hidden clears the selection.
- **Read-only.** Nothing in an archived workspace can change: not its title, folders or todo list, no new
  conversation, nothing sent to its conversations, and their settings, stop, dismiss, fork and blockers
  are refused as well. Its conversations show as archived, and their banner says the workspace is
  archived, with an **Unarchive workspace** button. Conversations can't be moved into or out of it, nor removed from it;
  Claude can't add a draft to it or register a blocker there. Deleting it is still possible.
- **Unarchive** (in the menu, or the banner of a conversation in it) makes it normal again. Its conversations are as they
  were: those archived on their own stay archived.
- It no longer counts for the browser tab's waiting count, and archiving marks its conversations read. Claude's
  `list_workspaces` leaves archived ones out unless it is asked for them.

## Workspace todo lists

Every workspace has its own todo list, for the things you still have to do for it. It sits below the workspace's
conversations; the two share that column half and half, and the border between them can be dragged.

- **Adding.** Type in the field below the list and press Enter. The item goes at the end of the list. A long title
  wraps: the field grows with it, up to 30% of the todo list's height, and then scrolls. An item is one line, so a line
  break (eg. in pasted text) becomes a space.
- **Completing.** Tick the item's checkbox, or press Space on it. Unticking it makes it to do again.
- **Show completed.** Ticked, the list shows the completed items too (struck through), so you can untick them. The
  label shows how many there are. The choice is remembered in the browser, for all workspaces.
- **Just completed items stay.** Without Show completed, an item completed since you last looked at the list
  stays in it, struck through, so you see that it was done (by Claude, or a click of yours) and can undo it. It
  goes once you've looked and then leave: when you select another workspace (or close or reload the page), the
  items completed so far count as seen, and are hidden the next time. Looking means the workspace was selected
  while the window had the focus: an item Claude completes while you're elsewhere (another workspace, another
  app) still shows when you come back. If the window didn't have the focus when you left, only what was completed
  before it lost the focus counts as seen. This is remembered in the browser, per workspace
  (`todos.lastSeen`); a workspace you haven't seen before in this browser counts as seen just then.
- **✓ Claude** after an item's title marks an item Claude completed, wherever a completed item shows (just
  completed, or with Show completed). Its tooltip says in which conversation and when.
- **Editing.** Clicking an item's title edits it in place, as do Enter, typing and Edit in its menu. An empty title
  isn't saved.
- **Deleting** an item is in its context menu, after confirming.
- **Properties…** (the last item of its context menu) opens the item's properties dialog:
  - **Todo**: the title in a text area of a few lines, so a long one is easy to read. It can be edited there too.
    Enter is OK (Shift+Enter for a new line, which becomes a space when saved, as an item is one line).
  - **Done**: a checkbox, to complete the item or make it to do again.
  - **Created** and **Completed**: the date and time, read-only ("Not yet" while it's to do). Below each: who
    did it, "by you" or "by Claude in *conversation*". The conversation's name links to it: clicking it closes the
    dialog and opens the conversation, in the workspace it is in now, at the tool call that did it (see "Links to
    conversations" above). A conversation that no longer exists is
    named as such, without a link. Items from before this was recorded show only the time.
  - Nothing is stored until OK.
- **In the workspace list**, the Todos column shows how many items are still to do (`3`), in both views. It is
  empty when there are none left (or no items at all). Its tooltip says how many are left of how many there are.
- Changing the todo list doesn't count as updating the workspace: it doesn't change its
  place in the workspace list.
- **Claude** can add items, read the list and complete or reopen items, with the tools `add_todo`, `list_todos` and
  `set_todo_done` (see [conversations.md](conversations.md)). Ask it to remind you of something and it goes on the list.
  It also adds, on its own, each step its reply leaves for you to do yourself (eg. store a secret, fill in a placeholder
  in a config file), and tells you when it does. When you say you did an item, or ask it to tick one off, it completes
  it. It doesn't need permission for any of these. It can't change the title or delete items. Each item records
  who added and completed it (you, or Claude in which conversation and tool call), for the properties dialog.
  Completing an item yourself, also one Claude added, records you; making it to do again forgets who completed it.
- The items are stored in `workspaces.yml` with the workspace (see [storage.md](storage.md)), so every open browser shows the
  same list.
