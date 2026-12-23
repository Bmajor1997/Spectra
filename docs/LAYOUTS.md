# Workspace layouts and docking

This page describes the classic layout. [VIEWS.md](VIEWS.md) describes the default one.

This covers part of master brief §34: persistent workspace layouts, and panels that can be docked and resized.

![Inspector on the left, Problems docked right, agent console docked bottom](media/docked-layout.png)

## What already existed

These are unchanged here:
- The source panel and the inspector resize with drag splitters, which also work from the keyboard.
- Their widths are saved and fitted to the window.
- The operating layouts are Ambient, Standard, Focus and Compact.
- The sidebar collapses.

All of this persisted between launches.

## Docking

| Panel | Positions |
|---|---|
| Inspector | Right (default) or left |
| Agent console | Floating (default), docked left, docked right or docked bottom |
| Problems | Floating (default), docked left, docked right or docked bottom |

- A floating panel sits over the 3D view, as before.
- A docked panel takes room from the 3D view instead.
- Two panels docked to the same edge share it.
- **Resizing docks:**
  - Each dock has a splitter. The left and right docks share one width; the bottom dock has a height.
  - Splitters work with the pointer and from the keyboard (arrow keys, Shift for bigger steps, Home and End).
  - Dragging a splitter no longer selects text.
  - Docks are fitted so the view keeps at least 260 × 160 px.
- **Choosing a position:**
  - from the position menu in the panel's header;
  - in Settings → Layout;
  - from the command palette ("Agent console: docked bottom", "Move inspector to the left").
- Communication keeps the console filling the view, with no position menu. Layouts without overlays (Ambient, Compact) show neither panel, so nothing is docked there.
- A panel moved to another dock is re-created. Its draft and transcript are kept, because they live in the store. Local view state (the transcript filter, a pin) resets.

## Saved layouts

Settings → Layout → *Layout name* → **Save current** saves:
- the operating layout;
- all panel sizes, docks and the inspector side;
- whether the sidebar is collapsed.

Managing layouts:
- **Apply** restores a layout. It is also in the palette as "Apply saved layout: name".
- **Update** replaces a layout with the current one.
- **×** deletes it.
- **Reset to the default layout** restores Spectra's defaults and keeps the saved layouts.

Limits:
- Names are one trimmed line of at most 40 characters. Saving under an existing name (case ignored) replaces that layout.
- At most 12 layouts.
- They are stored on this computer (`spectra.layouts.v1`); invalid entries are dropped when read.
- A layout does not choose a workspace page or a repository.

## Not in this change

- Detaching panels into separate windows and multi-monitor placement came later: see [DETACHED_PANELS.md](DETACHED_PANELS.md).
- Dragging panels by their title bar to dock them. Docking is chosen from the position menu.

## Verification

- Unit tests:
  - `layouts.test.ts`: names, parsing with repair, replace by name, cap;
  - `layout.test.ts`: panel repair, grid order for a left inspector, dock fitting.
- Linux desktop under Xvfb:
  - docked the console bottom and Problems right, and the 3D view shrank;
  - dragged both splitters; the height persisted across a reload;
  - moved the inspector left;
  - saved "Review", reset to the default, then applied "Review" from the palette;
  - Communication still fills the view.
- Problems found and fixed during the check:
  - the bottom-docked console cut off its Send button at the old default height;
  - splitter drags selected page text;
  - the Layout settings overflowed the panel.
- Not exercised: left docks, two panels sharing one dock, keyboard resizing of the new splitters, Focus layout, Windows and macOS.
