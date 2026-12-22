# Detached panels and multiple displays

This covers the last two items of master brief §34: dockable, resizable and **detachable** panels, and **multi-monitor support**.

![The main window on one display; Activity Timeline and Security activity in their own windows on the other](media/detached-panels.png)

## What can be detached

| Panel | Where to detach it | What its window shows |
|---|---|---|
| Activity Timeline | **Open in its own window** on the Activity Timeline page | The open repository's timeline, with its filters and search |
| Security activity | **Open in its own window** in Guardian → Live Activity | Guardian's live security events, read every two seconds |

Both can also be opened from the command palette and from Settings → **Windows and displays**.

- **While a panel is detached,** its place in the main window says so. It offers **Show the window** and **Bring it back here**.
- **Inside the detached window,** **Back to the main window** closes it, and the view is shown in the main window again.
- **Timeline file names are links.** Clicking one brings the main window forward with that file selected in Live Explorer. The main window checks the file against its own open repository first.
- **Panels follow the repository.** When the main window opens another repository, a detached timeline switches to it.

### Why only these two

A detached window is a separate web page. It shares no memory with the main window. A panel can only be detached if everything it shows can be read again from Spectra's native side.

The timeline and Guardian's activity feed are kept natively. The agent console, Problems, the editor and the Inspector hold live state in the main window: unsaved drafts, editor buffers and running sessions. Moving them into another window would mean rebuilding that state, and §34 says to "preserve unsaved work and active sessions across layout changes". So those panels dock inside the main window ([LAYOUTS.md](LAYOUTS.md)) and are not detached.

### What a detached window may do

Detached windows are **read-only**. Spectra's native side checks every command against the window that sent it (`window_may_call`), and refuses everything else, including commands added later.

| Window | May call |
|---|---|
| Activity Timeline | Read the timeline of the repository the main window gave it, ask the main window to show a file, list displays, move itself, close itself |
| Security activity | Read Guardian's activity feed, list displays, move itself, close itself |

A detached window cannot:
- send to agents or approve anything;
- change files or settings;
- delete the timeline (the delete control stays in the main window);
- read another repository's timeline.

Guardian's approval windows are unchanged and are still the only place a request is answered. Stop all agents stays in the main window's sidebar.

## Displays

- **Settings → Windows and displays** lists:
  - each connected display: name, resolution, scaling, and whether it is primary;
  - which display each Spectra window is on, with a picker that moves the window there. The window keeps its size, shrinks if needed to fit, and is centred.
- **Each detached window** has the same picker in its header.
- **The palette command** "Move Spectra to the next display" moves the main window.

**Remembering positions:**
- Each detached window's position is remembered (`panels.json` in Spectra's config folder).
- Detached windows that were open when Spectra quit reopen at the next start.
- A window whose display is no longer connected opens on a connected one instead. This uses the same rules as the main window ([WINDOW_SIZING.md](WINDOW_SIZING.md)).

**Quitting** from the main window closes the detached windows too. They don't keep Spectra running.

**Fixed in this change:** the main window's remembered position (`window.json`) was updated by every window's moves, not only its own. A Guardian approval window or a detached panel could overwrite it. Now only the main window's own moves are recorded.

## Verification

**Unit tests:**
- Rust `panels`:
  - which commands each panel may call, and that everything else is refused;
  - first placement against the right edge, including small and high-DPI work areas;
  - restoring a panel on its display, or a fresh placement when that display is gone;
  - moving to a display: size kept or shrunk, then centred;
  - which display a window is on, including nested and identical displays;
  - `panels.json` round trip.
- `window_may_call`: a panel cannot call agent commands; an unknown panel label is refused.
- `panels.test.ts`: display cycling and labels.

**Desktop, Linux:** run on a TigerVNC X server with two RandR monitors side by side, LEFT and RIGHT, each 1600×1000. GTK also reports the whole 3200×1000 screen as a third display. This is a virtual set-up, not two physical monitors. Checked:
- Detaching the timeline opened it on the main window's display, and the main window showed the notice.
- Its picker moved it to RIGHT. Clicking `app.py` in it selected `app.py` in the main window's Live Explorer.
- **Back to the main window** returned the view. Reopening put it back on RIGHT at the same place.
- Settings listed the displays and the windows. It opened Security activity, and the palette command moved the main window to RIGHT.
- Security activity showed a Guardian authorization (requested, then denied) as it happened, while the approval itself stayed in Guardian's window.
- Closing the main window quit Spectra and remembered both panels. They reopened at the next start.
- **With RIGHT disconnected** (the screen shrunk to 1600×1000), the windows that had been on RIGHT, the main window included, opened on the remaining display.

**Found and fixed during the check:**
- the main-window position bug above;
- timeline rows breaking apart in a narrow window (they now wrap below 720 px);
- the picker naming the whole-screen display instead of the monitor;
- Settings not noticing moves made elsewhere.

**Not explained:** once, a Spectra process that the dev server had restarted did not quit when its main window was closed. I could not reproduce this in five later closes, including one after the same kind of restart.

**Not exercised:**
- physical monitors;
- Windows and macOS;
- mixed scaling between displays;
- a window manager's own drag between monitors (windows were moved with Spectra's pickers and `xdotool`);
- screen readers.
