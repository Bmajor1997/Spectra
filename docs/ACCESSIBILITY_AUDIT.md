# Accessibility and usability audit (§38, Guardian §13)

This audit covers the observatory's pages, overlays and Guardian on the
`feature/accessibility-audit` branch. It records what was checked, how, what
was fixed and what was **not** checked. The results come from three kinds of
run, kept apart below:

- **Browser build (automated).** Chromium through Playwright, against the
  browser dev bridge, with axe-core 4 (WCAG 2.0/2.1 A and AA plus best
  practice). axe was installed for the audit only. It is not a project
  dependency.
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

## Not checked, or limited

- **Screen readers.** No NVDA, JAWS, VoiceOver or Orca session was run. The
  structure that axe checks (names, roles, landmarks, live regions) passes;
  what a reader announces was not heard.
- **Windows and macOS**, including Windows' forced-colours mode and macOS
  "Increase contrast". The in-app high-contrast setting was checked on Linux
  only.
- **Detached windows.** The Activity Timeline and security activity windows,
  and Guardian's own window, do not yet take the in-app high-contrast and
  reduced-motion settings. They follow the system settings only.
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
