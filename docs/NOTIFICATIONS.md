# Notification center

**Notifications** (Utility in the sidebar) collects everything that needs you
(master brief §31). The status bar button opens a short
panel in every layout; the page adds filters, grouping, pending approvals and
preferences. Every notice comes from an event Spectra observed or an agent
reported. Nothing is inferred. The latest notices are kept on this device and
come back after a restart (see [History](#history)); the
[activity timeline](TIMELINE.md) and Guardian's journal keep the full record.

![The notification center after a run in which Claude Code was refused a tool](media/notification-center.png)

## Sources

| Brief item | Category | Source |
|---|---|---|
| Agent completion | Agent runs | A managed run finished, failed or was stopped (the shell's run-ended event) |
| Assignment completion | Assignment completion | Guardian's journal records `Complete` on the Assignment Board. The notice says that completion is not verification |
| Agent assistance requests | Agent needs help | Claude Code's `permission_denials` at the end of a print-mode run (tool names only, never their input), and permission or notification events when an agent's stream reports them |
| Pending approvals | (shown live) | Guardian's pending authorizations, read every 2 s while the page is open. Guardian already interrupts with its own window, so no extra notice is raised |
| Test failures | Test failures | A failed check whose command looks like tests (`test`, `pytest`, `unittest`, `jest`, `vitest`, …) |
| Build failures | Build failures | A failed check whose command looks like a build or type check (`build`, `tsc`, `make`, `gradle`, `cargo check`, …). Tests win: `make test` is a test |
| Verified resolutions | Verified resolutions | A check passes after the previous finished run of the same command in the same repository failed, or an assignment verification was accepted |
| Security warnings | Security warnings | Guardian refused a request, refused to share an excerpt, or saw a file touched outside its assignment (observed, not prevented) |
| Guardian incidents | Guardian incidents | Guardian held a message, or an agent reported a write during a read-only run |
| Quarantine events | Quarantine | Guardian quarantined an agent and stopped its runs |
| Runtime disconnection | Runtime | Three failed reads in a row of Guardian's activity feed (about 6 s), and its recovery; or a stop signal that could not be confirmed |
| Resource exhaustion | Resources | A launch refused because the concurrent run ceiling was reached. The shell now reports this apart from a busy session. One notice, from Guardian's own event (`launch-over-ceiling`); any other refusal is still a security warning |
| GitHub activity | — | **Not available.** This build does not read GitHub events, and the page says so |

The same rules as before apply. Something you did yourself (a pause, a
completion, a verification) is listed as already read and never sent to the
desktop. Repeats of one notice within ten minutes are grouped with a count.

## Unread, filtering, grouping and navigation

- **Unread state:** a notice stays unread until you open it with **Show**, mark
  it read, or use **Mark all read**. Opening the panel no longer clears the
  count. A grouped repeat keeps its read state unless it is louder than before.
- **Filters:** by category, unread only, and this repository. Notices that name
  no repository stay with every repository.
- **Grouping:** by category on the page; repeats are always grouped.
- **Navigation:** **Show** opens:
  - the agent session, for runs and help requests;
  - Problems, for checks;
  - the incident itself, for a scan, a quarantine or a held message; the right Guardian section for other security notices;
  - Mission Control, for assignments.
  From Ambient or Compact it first switches to the Standard layout.

## History

The desktop app keeps the latest 100 notices on this device, so notices from
earlier launches come back after a restart, marked **earlier launch**, with
their read state.
- **Where:** `notices/notifications.json` in Spectra's local data folder.
  Writes are atomic, and the file is readable by your account only on Unix.
  On Windows, it inherits your profile folder's permissions.
- **What:** only what the list shows: title, detail, category, tone, time,
  repository id and where **Show** goes. The native store checks each notice
  when saving and loading: known categories, tones and targets only, bounded
  text, and text that looks like a credential is withheld with the same check
  Guardian uses (it can miss secrets). Unknown fields are dropped.
- **When:** about a second after the list changes, and before the window closes if a change is still waiting. Nothing is saved before
  the earlier notices have been read, so a new launch never replaces them
  with an empty list.
- **Unreadable file:** it is never overwritten. The page says why notices are
  not being saved. **Clear** deletes the file, and saving starts again.
- **Clear** (page and panel) asks for a native confirmation, then deletes the
  list and the saved copy. Cancelling changes nothing. Guardian's audit
  journal and the activity timeline are not affected.
- An earlier notice is never sent to the operating system again, and a new
  notice is never folded into an earlier one.

## Preferences

Each category can be listed or hidden, and sent to the desktop or not. The
choices are kept on this device.
- Desktop notifications still need the global **Desktop** switch.
- They are sent only while Spectra is in the background, and show only the outcome.
- Other checks, verified resolutions and assignment completion are not sent to
  the desktop by default.
- Guardian incidents and quarantine cannot be hidden.

## Compact and Ambient

The status bar keeps **Notifications** in every layout. While an incident,
quarantine or error-level security warning is unread, it reads
**Security · N**, in the error color. The panel links to the full center,
switching to the Standard layout. On windows narrower than 1600 px, the status
bar now hides its decorative group captions, so the layout switch no longer
scrolls out of reach when the button appears.

## Verification

- Unit tests (`notifications.test.ts`, `alerts.test.ts`) cover:
  - test and build classification, and resolution after a failure;
  - help notices that never carry tool input;
  - the launch ceiling told apart from a busy session;
  - preferences parsing, with critical categories never hidden;
  - hidden categories dropped, and desktop only for the chosen ones;
  - read state;
  - filters, grouping and the critical count;
  - assignment completion and verification, and Guardian categories;
  - feed loss and recovery.
- The Rust test `reports_permission_denials_before_the_result` covers the
  Claude Code parser.
- Linux desktop under Xvfb, with a stub Claude Code whose result carried a `permission_denials` entry:
  - the run raised **Agent runs** and **Agent needs help** notices;
  - grouping, Mark read and Unread only worked;
  - **Show** opened the CL-01 session, where the denial also appears;
  - in Ambient the button stayed in the status bar, and its link opened the center in Workspace.
- Not exercised on the desktop:
  - Guardian incidents and the **Security · N** label;
  - assignment notices;
  - feed loss;
  - the launch ceiling;
  - desktop delivery of the new categories.
- Not run on Windows or macOS.

History (notification history fold): U (`notices::tests`: restart, cap,
newest first, owner-only file, checks and credential withholding, an
unreadable file never overwritten; `notifications.test.ts`: restore, no save
before the earlier notices are read, no save after a read failure, a cancelled
Clear keeps the list, no folding into earlier notices). D (Linux desktop): a
failing check's notice was saved (mode 600), came back after a restart as
"earlier launch", unread; Clear's confirmation, cancelled, kept the list and
the file; confirmed, it removed both.
