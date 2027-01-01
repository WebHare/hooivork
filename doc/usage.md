# Claude's usage limits

With a claude.ai subscription (Pro, Max, Team, Enterprise), Claude Code may only use so much within a 5-hour
session window and within a week, and some models have a weekly limit of their own. Hooivork shows how much of
each is used, so you see a limit coming before Claude stops at it.

## The meter

The meter sits at the right end of the status line below the message box (`components/UsageMeter.tsx`).

- **The pill** has two thin bars: the 5-hour session window on top, the weekly window below. Next to them is the
  highest percentage of all windows (including the model-specific ones), the one that will stop Claude first. A dot
  on the left has the colour of the worst window.
- **Colours**, per bar: green while normal, amber for a warning, red when critical. The red bar pulses from 98%.
  The colour follows the severity the server gives each window; for a window without one: a warning from 75%,
  critical from 90%.
- **The pace line**: a thin red line (1px wide, sticking out 1px above and below the bar, 2px in the popup) marks
  how much of the window has passed: where the usage would be if it were spread evenly over the window. A bar that
  runs past its line is likely to hit the limit before the window resets. The server only says when a window
  resets, so its start is estimated as the reset time minus its length: 5 hours for the session group, 7 days for
  the weekly group. Windows of another group, or without a reset time, get no line. Hovering the line in the popup
  shows the percentage of the window that has passed.
- **Hovering** shows every window with its percentage.
- **Clicking** (or Enter/Space) opens a popup above the meter with:
  - every window the server reports, grouped (session, weekly), each with its percentage, a bar, and when it
    resets: "Resets in 2h 14m" within a day, else the weekday and time ("Resets Sun 04:00"), followed by the
    full date and time;
  - the model-specific windows, eg. "Weekly · Fable";
  - the extra usage (paid overage) spent this month, when the plan has it enabled;
  - a warning when a window is at 85% or more;
  - a legend for the pace line, with a short red mark: "The line shows how much of the window has passed. If the
    bar runs past it, you're using more than an even pace would." It's left out when no window has a pace line;
  - when it was last updated, and a Refresh button. When the last update failed, the error is shown too, with the
    windows from before.
- The popup's text wraps within the popup, whatever the length of the dates and the warning: nothing sticks out of it
  or is cut off. It doesn't take over the text styles of the status line it hangs in (see "Popups inherit text styles"
  in [development.md](development.md)).
- Escape or a click elsewhere closes the popup.
- **With more than one Claude account** (see "Accounts" in [settings.md](settings.md)) each account has limits of
  its own. The meter shows the account in use: the selected conversation's (it stays with the account it started
  with), or without one the selected workspace's, the account a new conversation would get. The pill starts with
  the account's title, and the popup names the account (and its folder) below its heading. For a conversation whose
  folder is no account anymore the meter isn't shown. The usage of every account is also shown in Settings >
  Accounts and in the workspace's account selector.
- The meter isn't shown when plan limits don't apply (Claude Code uses an API key, Bedrock or Vertex), when the
  usage isn't known yet, or when it can't be fetched at all.

## Where the numbers come from

Claude Code knows the subscription's usage windows. The Agent SDK gives them with
`usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })` on a running query: the data
behind Claude Code's `/usage`. As its name says, the SDK may change or drop it in any release, so only
`fetchPlanUsage` in `src/server/usage.ts` calls it, and `toUsageReport` reads the answer defensively. If it breaks,
the meter disappears (or keeps its last numbers, with the error in the popup); nothing else is affected.

- `fetchPlanUsage` starts Claude Code just for this, without a prompt, with the same environment as conversations
  of the account (`getClaudeEnv` with its folder), in the system's temporary folder, without settings (no hooks) and without saving a session.
  It asks, and stops it. That takes about half a second and uses no tokens. After 30 seconds it gives up.
- The answer's `limits` are the server's own rows: which windows apply, their labels, order and severity. Hooivork
  shows those. An answer without them falls back on the named windows (`five_hour`, `seven_day`, `seven_day_opus`,
  `seven_day_sonnet`, `model_scoped`).
- The `UsageMonitor` keeps the latest report of an account. It fetches when the backend starts, every 3 minutes while plan
  limits apply (every 30 minutes when they don't or fetching fails), 5 seconds after a turn of a conversation of
  the account ends (but not more often than once a minute), and when you click Refresh. One fetch runs at a time.
- `AccountUsage` has a `UsageMonitor` for each account, kept in step with the accounts in the settings: one for a
  new account, none for a removed one, and a fetch right away for an account whose folder changed.
- Each new report is pushed to every browser with its account's id (the `usage` WebSocket message, "" for the
  default account); a browser that connects asks for those of all accounts (`getUsage`). Refresh calls
  `refreshUsage` with the account.
- The tests use a fake fetcher: they never start Claude Code for this.
