# The new layout: four views beside a permanent map

**Status: the default**, also for people who used Spectra before it. To go back, turn off Settings → *New layout*, or choose "Return to the classic layout" in the command palette. Nothing is lost either way: both layouts show the same workspaces, and Spectra remembers the choice. The other pages in this folder name places as the classic layout does; the table below translates.

## Where everything is

| View | Tabs | Classic workspace |
|---|---|---|
| Explorer | Map and files · File changes · Summary | Live Explorer · Editor Genesis · Overview |
| Agents | Conversations · Assignments and handoffs · Connections | Communication · Mission Control · Agent Connections |
| Review | Changes · Checks · Commit · Pull request · Ready to merge | Source Control |
| History | Timeline · Conversations · Files · Decisions · Replay | Activity Timeline · Past Conversations · File History · Decisions · Replay |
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

## The map in each view

The map is the same map everywhere; only what stands out changes.

| View | What stands out |
|---|---|
| Review | Changed files and the folders they are in keep their light and their names; the rest is dimmer, never hidden |
| Agents | A thin line through the files each agent went to in its latest run (six agents at most), and a line between two agents while a conversation passes from one to the other. It is broken and yellow while Guardian holds it. Nothing on these lines moves |
| Guardian | A silver ring around protected files and folders, sixty at most. `guardian_protects` asks the same rule that refuses a write; the ring does not protect anything by itself |

A sphere's shape is its state: solid while working, a rim when idle, a rim with a square when stopped, a broken rim when quarantined. Its name and its chip say the same in words. Stopped and quarantined come from Guardian's report; without a report, neither is shown.

## Showing only some files

View → *Show*: Everything, Changed or Agents (also in the command palette). It holds for the map and the list. A note on the map says what is shown and leads back to everything. It is not saved, ends when another repository opens, and does not apply in Replay. It only changes what is drawn: checks, commits and Guardian still cover every file.

## The map as a list

Explorer → *Map* or *List* (or "Show the repository as a list" in the command palette). The list shows the same files and folders, changes, errors and agents, and shares the map's selection. It is for a screen reader, for the keyboard alone, and for a computer that cannot draw the map: if the 3D view fails, it offers the list. It is remembered, and it stands beside the other views too. Replay plays on the map, so there the map is shown.

Arrow keys move, Right and Left open and close a folder, Enter opens a file. Only the rows on screen are built, so a large repository costs no more than a small one.

## History

- **Conversations:** what each session said and did, from earlier launches and this one, with search and playback. Read only; "Open in Agents" is the way to write.
- **Files:** the timeline file by file. It holds what agents reported changing and what you saved in Spectra, not changes made by other programs.
- **Decisions:** handoffs between agents, then approvals, denials and refusals. Guardian's sealed journal stays the authoritative record.

All three only read what the timeline, saved conversations and saved handoffs already hold (`src/state/past.ts`). Nothing new is stored.

## More than six agents

- The title bar shows one chip for each assignment, with its number of sessions; it opens to them. Sessions without an assignment are together, last.
- On the map, sessions at the same star share one sphere ("CL-01 +3"). So do those in one folder when it is small on screen; they part when you come nearer. A shared sphere shows a quarantine if any session in it has one, and otherwise the working one. Where names would overlap, working agents keep theirs.

Up to six, every session has its own.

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

- Sessions started outside Spectra and people have no chip.
