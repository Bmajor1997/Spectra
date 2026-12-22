# Accessibility and usability audit (§38, Guardian §13)

This audit covers the observatory's pages, overlays and Guardian on the
`feature/accessibility-audit` branch. It records what was checked, how, what
was fixed and what was **not** checked. The results come from three kinds of
run, kept apart below:

- **Browser build (automated).** Chromium through Playwright, against the
  browser dev bridge, with axe-core 4 (WCAG 2.0/2.1 A and AA plus best
  practice). axe is not a project dependency. Since §40 the same rules run
  in Assurance on every pull request (`e2e/a11y.mjs`, axe installed on the
  runner beside Playwright); that gate found a contrast failure on the
  command palette's highlighted shortcut, fixed with it.
- **Desktop app on Linux (manual, screenshots).** The Tauri app under a
  virtual X display (Xvfb) in a cloud container, with no window manager.
- **Code reading.** Used where neither run reaches, and named as such.

Windows and macOS were not run. No screen reader was used.

![Overview in a 1024×640 desktop window with high contrast on](media/accessibility-small-window.png)

## Results

| Area | How | Result |
|---|---|---|
| Automated rules, every sidebar page | axe, 11 pages × standard and high contrast | 0 violations on all 22 page states |
| Overlays | axe on the palette, shortcuts, context menu, Problems, agent console, setup guide | 0 violations, except one moderate `region` on the context menu (a pop-up outside the landmarks; accepted) |
| Keyboard focus | Tab through the first 80 stops, checking each focused element for a visible outline, ring or shadow | 79 stops, 0 without a visible indicator |
| Window sizes | 1024×640, 1280×720 at 150 %, 1366×768, 2560×1440, 3840×2160 | The page never scrolls; the status bar, emergency stop and Guardian badge stay in view. The only controls outside the window are Navigator rows below its own scroll list |
| Contrast | axe colour-contrast, both modes | Every text token at least 4.5:1 on every surface it is used on |
| Severity without colour | Code and screenshots | Guardian severities carry a glyph and a word (◇ Low, ◆ Moderate, …), not colour alone |
| Reduced motion | Code; browser | Follows the system setting. The in-app setting now also stops CSS transitions and animations |
| Small and large desktop windows | Desktop, 1440×900 and 1024×640 | Screenshots of every Guardian section, Mission Control, Communication, Agent Connections, the Activity Timeline and Overview. Fixes below |
| Multiple monitors | Desktop, two virtual monitors | Done in [DETACHED_PANELS.md](DETACHED_PANELS.md) |
| Empty states | Desktop, a new repository with no commits | Overview, Live Explorer, Navigator, Timeline and Agent Connections each say what is empty and why |
| Disconnected agents | Desktop, Codex not on PATH | Overview and Agent Connections say "not found"; the Inspector's Ask Codex button is now disabled with the reason (fix below) |
| Large repository | Browser, a synthetic tree of 20,000 one-line files | Indexed and drawn; search and palette answer within 0.4 s while a page covers the view (fix below). See the limits section |
| Long conversations | Code | The agent console keeps the newest 600 entries per conversation (`MAX_ENTRIES`); it was not filled to that length in this audit |

## Fixed in this branch

- **Contrast.** The tertiary text colour `--text-3` went from `#767b7f` (as low
  as 3.9:1) to `#8a8f93` (at least 4.84:1). The palette group label and the
  context-menu hint keep full contrast on the highlighted row.
- **High contrast changed nothing in the interface.** The setting only
  affected the 3D scene. It now raises the text and border tokens and
  thickens focus outlines across the app (`:root.hc`).
- **Landmarks and headings.** The workspace is a `main` landmark. Every page,
  Live Explorer included, has one level-1 heading. Headers and footers inside
  Settings, the shortcuts dialog and the setup guide no longer count as extra
  page banners or content-info landmarks.
- **ARIA.** The search box points `aria-controls` at its result list only
  while that list exists. The 3D canvas is an image with a label that names
  the keyboard routes through the same content: the Navigator, search and
  the palette.
- **Focus.** The resize splitters had no visible focus. They now show a brand
  outline.
- **Small windows.** At 1366×768 and below, the page scrolled and pushed the
  status bar and the emergency stop off-screen. The grid rows can now shrink
  (`minmax(0, 1fr)`). Below 1060 px the status bar drops its counters so the
  layout and detail switches stay whole. The repository name and branch chip
  end in an ellipsis instead of overlapping the controls beside them.
- **Guardian.** In Live Activity, "Open in its own window" now sits with the
  filters. In Audit History, times stay on one line, and the table scrolls
  sideways in a narrow window instead of being cut off.
- **Empty folders.** The Navigator showed a blank panel for a repository with
  no files. It now says that there is nothing to show.
- **Missing agent.** "Ask Codex" opened a draft for a CLI that is not
  installed. Like the context menus, the button is now disabled and says why.
- **Hidden 3D view.** The scene kept drawing while a page covered it. On
  20,000 files under software rendering, typing in the palette took 21 s and
  search 9.5 s. A covered view now draws no frames (the scene, selection and
  camera are kept), and the same steps take 0.35 s and 0.09 s. Returning to
  Live Explorer resumes drawing, checked at about 20 fps in the browser build.

## Second pass (`feature/ux-audit`)

Run on the desktop app on Linux (Xvfb, no window manager) at 1024×640, with
the newer surfaces open: the debugger, the agent console, the Activity
Timeline, the Guardian approval window, a detached window. Every finding
below was seen in a screenshot of the running app, fixed, and seen again
fixed in the same app.

| Seen at 1024×640 | Fix |
| --- | --- |
| The breadcrumb cut the current file name mid-letter ("main.c" showed as "r"), with no ellipsis. | Outer folders give way first and end in an ellipsis; the current item keeps its full name. Each segment has its full name as a tooltip. |
| The branch chip cut "master" to "m" with no ellipsis. | The chip's label hides below 1100 px wide; the chip keeps its width. |
| The source header's controls (Debug, Edit, the close button) ran out of the pane. | The header wraps onto more rows. |
| The Debug pop-up's left edge was under the pane's edge, hiding its labels. | The pop-up spans the source header, inside the pane. |
| With the debugger open, its fixed column widths pushed the source pane under the inspector. | Call stack, variables and output sit side by side when there is room and stack when there is not. |
| The floating agent console's buttons ran past its right edge, and a section was squeezed to a sliver. | The console keeps at least 320 px, wraps its controls, and scrolls instead of squeezing a section. |
| Activity Timeline rows in a narrow window put the outcome and summary in 60–100 px columns. | The narrow layout starts at 860 px (it was 720); its first columns are fixed so rows line up. |
| Borders of the Debug pop-up, CI cards and problem tags used an undefined colour variable, so they had no visible border. | They use the theme's border colour. A script found no other undefined variable. |

Found by reading the styles, checked in the app:

- **Guardian window contrast.** Its tertiary text (`#6d6c68`) was 3.3–3.8:1
  on its backgrounds, under the 4.5:1 that WCAG AA needs. It is now
  `#8f8e89` (at least 5.3:1).
- **Detached windows and Guardian's window** ignored the in-app
  high-contrast and reduced-motion settings. They now apply them when they
  open and follow changes made in the main window while they are open.
  Checked in the desktop app: turning high contrast off in the main window
  dimmed the detached Activity Timeline's secondary text in place.

![Live Explorer with the agent console at 1024×640](media/ux-1024-explorer.png)
![The debugger in a narrow source pane](media/ux-1024-debugger.png)
![The Guardian approval window with high contrast on](media/ux-guardian-high-contrast.png)

### Third pass: long conversations, states, alerts, displays

Desktop app on Linux under Xvfb, driven with a stand-in Claude Code CLI
(a local script used only for these checks, run against a disposable
repository with a separate home folder). Guardian's approvals were answered in
its own window each time.

| Checked | Seen | Fix |
| --- | --- | --- |
| A run of 700 steps (over 1,000 log entries) | Past the log's 600-entry limit the log stopped following the run: it sat at step 377 while the run finished. | The log follows its newest entry, not its length, and only while the reader is at the end. Scrolled up, it stays put. |
| The same run, top of the log | The first 450 entries had gone, the prompt with them, with no sign of it. | The log keeps every prompt and starts with "N earlier entries are no longer shown", saying what the Activity Timeline keeps. |
| The Activity Timeline for that run | It said the messages it did not keep "are in its conversation". The conversation had let them go too. | It now says they were not kept and that the conversation view shows its latest 600 entries. |
| Prompt refused for offline mode (error state) | Shown in red beside the prompt, which stays in the box. No hint of the way forward. | It now says "Not sent" and points to monitored mode under Agent Guardian. |
| Prompt denied in Guardian | The console said only "Cancelled". | "Not sent: the request was denied or closed in Guardian." |
| Failed run (the CLI exited with an error) | "CLI #2 · failed" and the CLI's own error text, in red. | No change needed. |
| Security alert: a synthetic credential-shaped line in the agent's output | Guardian stopped the run, quarantined the slot and paused the worktree. The line never reached the log. Sidebar, status bar ("Security · 1") and notifications showed it. | The notifications title was cut to "NOTI…"; the header now wraps. The incident's "Affected" column showed an internal dump (`3/Session { repo: … }`); it now reads "Run 3 · CL-01 session". The journal's stored text is unchanged. |
| Recovery after a restart | The hold survived the restart, but the Quarantine card no longer said why. | When the hold predates this launch, the card says so and points to Audit History, which keeps a digest of each event, not its reason. |
| Release | Asked in Guardian's window, then recorded as two Recovery events; the worktree returned to the offline profile. | No change needed. |
| 3840×2160 at 100 % | Pages keep a readable column; Live Explorer fills the window. | No change needed. |
| 3840×2160 at 200 % (`GDK_SCALE=2`) | A window saved at 100 % reopened at half its size, because the saved size is in device pixels. | The saved geometry records its scale; a window reopened at another scale keeps its size on screen. Older files restore as before. |
| The smallest window (640×440) at 200 % | Status-bar controls ran past its edge; the repository name vanished from the top bar. | Below 700 px of content the status bar wraps, Back and Forward give way (they stay on Alt+←/→ and in the command palette), and the path gives way before the repository name. |
| A window remembered on a monitor that is gone | Reopened on the remaining monitor, fully visible. | No change needed. |

![A 700-step run: the log says what it no longer shows and keeps the prompt](media/ux-long-conversation.png)
![Guardian quarantined a run that printed a credential-shaped line](media/ux-quarantine-alert.png)
![The hold released](media/ux-recovery-released.png)
![The smallest window at 200 %: the status bar wraps](media/ux-minimum-200pct.png)

Not done or limited:

- **Several monitors at once.** Xvfb shows the app one monitor. Moving
  between monitors and different scales side by side was not run; only a
  window remembered on a missing monitor was.
- **Loading states** were seen in passing (indexing, Guardian's state before
  it loads), not slowed down to inspect.
- **Console noise.** Each window logs a refused `notification.is_permission_granted`
  call made by the notification plugin's own start-up script. It has no
  visible effect. Granting it would give Guardian's window a plugin
  permission it deliberately has none of, so it was left as it is.
- Windows, macOS and a screen reader, as above.

## Not checked, or limited

- **Screen readers.** No NVDA, JAWS, VoiceOver or Orca session was run. The
  structure that axe checks (names, roles, landmarks, live regions) passes;
  what a reader announces was not heard.
- **Windows and macOS**, including Windows' forced-colours mode and macOS
  "Increase contrast". The in-app high-contrast setting was checked on Linux
  only.
- **Detached windows** now take the in-app high-contrast and reduced-motion
  settings (second pass, below). Checked on Linux for the Activity Timeline
  window. The Guardian approval window was seen with high contrast on, but
  not compared side by side with standard contrast.
- **The Guardian tabs in the browser build.** Guardian is desktop-only, so
  axe never ran on it. It was reviewed from desktop screenshots.
- **GPU performance.** Every frame rate here comes from software rendering in
  a container. With 20,000 files the visible 3D view runs at about 1 fps
  there. Real graphics hardware was not measured;
  [BENCHMARKS.md](BENCHMARKS.md) has the indexer and scene timings by size.
- **Live security alerts and recovery.** Threat, quarantine and release
  flows were not triggered again in this audit. Their screenshots and tests
  are in [GUARDIAN.md](GUARDIAN.md). Here only their empty states were
  reviewed.
- **Loading and error states** were seen in passing (repository indexing,
  "Codex not found"), not forced one by one.
