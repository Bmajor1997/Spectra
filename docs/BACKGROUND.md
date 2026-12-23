# System tray, background status and window behavior

This covers part of master brief §34: system tray integration, background runtime status, and close and minimize behavior that the user can configure.

![Settings → Window](media/window-behavior.png)

## Defaults

Nothing changes unless the user chooses it:
- the close button quits Spectra, which stops its agent runs as before;
- the minimize button minimizes to the taskbar.

## Settings → Window

| Control | Choices |
|---|---|
| Close button | **Quit Spectra** (default) or **Keep running in the tray** |
| Minimize button | **Minimize to the taskbar** (default) or **Hide in the tray** |

- The choice is saved natively in `window-behavior.json` in the app's configuration folder, because the window's own events read it.
- The tray choices are offered only when Spectra's tray icon exists, because a hidden window with no tray icon has no way back. With no tray, the choices are disabled and the reason is shown. A saved tray choice also falls back to quitting.
- On Linux, the icon counts as existing only when the session bus has a tray host (`org.kde.StatusNotifierWatcher`). The indicator library accepts the icon either way, even when nothing will display it. Older XEmbed-only trays are therefore treated as absent.
- If the indicator library is missing entirely, the tray costs only itself: creating it cannot crash Spectra.

## The tray

The tray menu has three items:
- a status line, which cannot be clicked:
  - "No agent runs active", or "N of M agent runs active", read from Guardian's admitted runs and the launch ceiling;
  - "· launches paused" is added while Stop all agents holds launches;
  - it is refreshed every two seconds;
- **Show Spectra**;
- **Quit Spectra**.

Quit first gives the page up to 3 seconds to finish saving conversation history and Relay decisions, as closing the window does. Closing to the tray does not wait, because nothing ends. Quit then takes the same exit path as closing the last window: agent runs are stopped, and if one cannot be cleaned up, the exit is paused with Guardian's explanation. On Windows and macOS, a left click on the icon also shows the window, and the tooltip repeats the status. Linux indicators support neither.

Unsaved editor edits are kept only in the window, so quitting asks first. When files have unsaved changes, Quit (from the tray) and a close button that quits show "N files have unsaved changes in the editor", with **Discard and quit** (or **Discard and close**) and **Keep editing**. Keep editing leaves Spectra open with the edits intact. A close button set to hide in the tray does not ask, because nothing is lost. The window reports only how many files have unsaved edits, never their text.

While Spectra is in the tray, its runs, checks and Guardian keep going. The tray does not offer Stop all agents: that stays in the window, with its confirmation.

## Fix in window placement

Hidden in the tray, the window reports a placeholder size (640×640 under GTK). The saved placement used to take that size, so the next launch opened small. `window_geometry.rs` now ignores size and position reports while the window is hidden.

## Verification

- Unit tests in `background.rs`:
  - defaults and unreadable files;
  - tray choices refused and ignored without a tray;
  - the status line.
- Linux desktop under Xvfb, with no window manager. A stand-in tray host on a private session bus registered the indicator and drove its D-Bus menu, the same interface a panel uses. With it:
  - the menu read "No agent runs active · Show Spectra · Quit Spectra";
  - "Keep running in the tray" was saved;
  - the close request a window manager sends (`WM_DELETE_WINDOW`) hid the window, and Spectra kept running;
  - Show Spectra brought the window back;
  - during a stub Claude Code run, with the window hidden, the menu read "1 of 1 agent runs active";
  - Quit Spectra stopped the run and exited;
  - the placement bug above was found and fixed here.
- Without a session bus, the same saved choice:
  - showed the tray choices disabled, with "the desktop shows no tray icons";
  - closing quit.
- Not exercised:
  - minimize to tray (Xvfb has no window manager to minimize with);
  - a real panel (GNOME with the AppIndicator extension, KDE);
  - Windows and macOS, including left-click and tooltip.
- Two things are not detected: a tray host that goes away while Spectra is hidden, and a second launch of Spectra while one is hidden (no single-instance handling).
