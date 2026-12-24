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
| Agents | The agents at their full light. Two that exchange a message meet halfway and return |
| Guardian | A silver ring around protected files and folders, sixty at most. `guardian_protects` asks the same rule that refuses a write; the ring does not protect anything by itself. If the answer cannot be read, the map says so and offers to try again |

Agents and Guardian are small points of light with a name. Their states, movement and what you can do with them: [AGENT_CORES.md](AGENT_CORES.md). A star with an unresolved security risk is red in every view: [SECURITY_RISKS.md](SECURITY_RISKS.md).

## Showing only some files

View → *Show*: Everything, Changed, Risks (all, or one severity) or Agents (also in the command palette). It holds for the map and the list. A note on the map says what is shown and leads back to everything. It is not saved, ends when another repository opens, and does not apply in Replay. It only changes what is drawn: checks, commits and Guardian still cover every file.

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
- On the map, sessions too close to tell apart share one core ("CL ×3 · CX ×2"); they part when you come nearer. Quarantined, failed and blocked ones always keep their own.

Up to six, every session has its own.

## Autonomy level

A session with an open assignment has that assignment's autonomy level on its chip: *Task: Obs*, *Con*, *Sup*, *Col* or *Del*, whole in a window of 1600 px or more, not at all under 1180 px, and always in the chip's name and tooltip. No level means no open assignment. **It says what the assignment is, not what the session cannot do:** Guardian holds the runs that start from the Assignment Board to it, and handoffs from those, not messages that you type to the session yourself.

## Asking without giving access

Under the box for a message: *Ask without giving access to this repository* leads to the isolated Python task and to the cloud review of an excerpt. A normal message goes to the agent's own CLI, which works in the repository.

## Attention

Decisions first: pending approvals (the one that expires first on top), Guardian's states, held conversations, handoffs, merge conflicts. Unread notices follow. An approval is still decided only in Guardian's own window. If approvals cannot be read, it says so.

## Ready to merge

It separates what Spectra observed here from what only GitHub can say. A check that has not run is *Unknown*, never *Yes*. Spectra does not merge.

## Agents started outside Spectra

A dashed, hollow chip for each kind ("Codex not controlled"), with a count past one. It opens Connections. Spectra only sees these agents through their hooks: neither Stop nor Guardian controls them. One that was silent for 30 minutes is not shown, because its end may not have been reported.

## Search

One box, in the title bar: files, text, agents, conversations, assignments, incidents and commands. See [COMMAND_PALETTE.md](COMMAND_PALETTE.md).

## What changed

An open file has **What changed**: the file against the last commit, or one of the changes Spectra saw to it, with when and who. Opening the file again, or at a line, shows its text. It reads what File changes keeps, and is also in the menus of files, Review and History.

## Settings

Everything that can be set is in Settings, by section. Notification rules, history, and shortcuts are the same parts as on their own pages. Agents and Guardian leads to Connections and to Guardian's limits, which stay where Guardian asks.

## Tokens

Both stylesheets take every type size, weight, colour and layer from a token. `npm run tokens` checks that in CI: a raw value is allowed only in `:root` and in the high-contrast theme.

## Words

Two names meant two things each, in both layouts:
- the star mode *Focus* is now **Nearby**; *Focus* is only a layout;
- the layout *Workspace* is now **Standard**.

## Not done yet

- People have no chip.
