# The new layout: four views beside a permanent map

**Status: the default**, also for people who used Spectra before it. To go back, turn off Settings → *New layout*, or choose "Return to the classic layout" in the command palette. Nothing is lost either way: both layouts show the same workspaces, and Spectra remembers the choice. The other pages in this folder name places as the classic layout does; the table below translates.

## Where everything is

| View | Tabs | Classic workspace |
|---|---|---|
| Explorer | Map and files · File changes · Summary | Live Explorer · Editor Genesis · Overview |
| Agents | Conversations · Assignments and handoffs · Connections | Communication · Mission Control · Agent Connections |
| Review | Changes · Checks · Commit · Pull request · Ready to merge | Source Control |
| History | Timeline · Replay | Activity Timeline · Replay |
| Guardian (title bar) | Now · Approvals · Incidents · Limits and rules · Audit | Guardian's eight sections |
| Attention (title bar) | Waiting for you · New; all notices and rules | Notifications |

`src/state/views.ts` holds this table. A test checks that every workspace has exactly one place, and another that every Guardian section does.

## How it behaves

- **One current workspace.** `useShell` still holds it. A view is only a frame, so links, notices and commands go to a workspace as before.
- **The map stays.** Other views are a panel beside it: narrow, half or full, remembered for each view. Under 820 px there is room for one of them, and Explorer shows the map.
- **Moving the map keeps the view**; opening a file goes to Explorer, which shows it.
- **Always on screen:** Attention, and Guardian joined to Stop. Their words shorten in a small window; they are never hidden.
- **Conversations have one place**, Agents. The console does not float over the map in this layout, also not with the Focus layout.
- **Problems** is a drawer under the map, unless it is docked to a side.
- **Replay** puts a silver frame on the map, and the status bar says *History*.
- Ambient and Compact are the same in both layouts.
- Alt+1 to Alt+4 open the views and Alt+5 Guardian.

## Attention

Decisions first: pending approvals (the one that expires first on top), Guardian's states, held conversations, handoffs, merge conflicts. Unread notices follow. An approval is still decided only in Guardian's own window. If approvals cannot be read, it says so.

## Ready to merge

It separates what Spectra observed here from what only GitHub can say. A check that has not run is *Unknown*, never *Yes*. Spectra does not merge.

## Tokens

`src/shell.css` takes every size, weight, colour and layer from a token. `npm run tokens` checks that in CI, and that the raw values left in `src/styles.css` only go down (`scripts/token-limits.json`).

## Words

Two names meant two things each, in both layouts:
- the star mode *Focus* is now **Nearby**; *Focus* is only a layout;
- the layout *Workspace* is now **Standard**.

## Not done yet

- History has no tabs for conversations, files and decisions.
- The map has no list view and does not group agents past three chips in the title bar.
- A launch refused at the limit still gives two notices, one from the launch and one from Guardian: Guardian's event does not say why it refused, and guessing could hide a different refusal.
