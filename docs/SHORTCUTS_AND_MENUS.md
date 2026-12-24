# Context menus, contextual agent actions and keyboard shortcuts

This covers master brief §34: keyboard shortcuts, context menus, and contextual agent actions. §34 describes the actions as letting developers "ask authorized agents to explain, investigate, fix, review or test selected files, code, folders and errors".

![Navigator context menu](media/context-menu.png)

## Context menus

Open one by right-clicking, or with Shift+F10 or the Menu key.

| Where | Items |
|---|---|
| A star, or a Navigator row | File: View source, What changed, Show in space, Show the containing folder, Copy path. Folder: Explore folder, Show the containing folder, Copy path. Then the agent actions. |
| A problem in Problems | Go to the location, Copy message, Copy location, Dismiss (not marked resolved). Then the agent actions. |
| A changed file in Review | View changes, Stage or Unstage (Guardian asks as always), Stage or unstage parts, Locate on the map, View source, What changed, Copy path. Then the agent actions. |
| An entry in History, or a file in File changes | Open the incident (if the entry began one that is still open), Open the agent's session, Copy this entry, Copy commit id, and for a file: View source, What changed, Copy path, and the agent actions. |
| Code in the editor | Monaco's own menu gains **Ask an agent about this…**. It opens Spectra's menu for the selection, or for the cursor's line: Copy location, then the agent actions. |

- **Without access to this repository:** the menus of a file and of code also have *Cloud review of an excerpt…* (nothing runs; a selection of up to 768 plain characters is filled in) and, for a Python file, *Isolated task on this file…*. Both only open the form: Guardian asks before anything is sent. See [EXECUTION.md](EXECUTION.md) and [CONTROLLED.md](CONTROLLED.md).
- **Keyboard:** the arrow keys, Home and End move through a menu; Enter runs an item; Escape or Tab closes it. Focus returns to where the menu was opened.
- **Shift+F10 and the Menu key:** these open the focused Navigator row's or problem's menu. With focus elsewhere and a star selected, they open that star's menu in the middle of the 3D view.

## Handing a failure to another agent

A failed run offers **Hand to Codex…** or **Hand to Claude Code…** at its end in the transcript and in the agent's menu on the map; a problem an agent reported offers it in Problems. It writes a draft for the other agent that quotes the task and the error and lists the files the run reported changing. Nothing is sent until you press Send. It is not offered for a quarantined agent. Passing on a *finished* reply is still Relay's, with its approval.

## Contextual agent actions

Each agent has its own section, Ask Claude Code and Ask Codex:

| Subject | Actions |
|---|---|
| File, or code in the editor | Explain, Investigate, Fix, Review, Test |
| Folder | Explain, Investigate, Review, Test |
| Error | Explain, Investigate, Fix |

- **A draft, never a send.** An action writes a draft in that agent's console, after any draft already there. Nothing is sent until you press Send. Guardian's checks, the session's mode and the agent's own permission settings apply as for any prompt. A context menu grants nothing.
- **Agents that are not available.** An agent whose CLI was not found is listed but disabled ("not installed"). In the browser preview every agent is disabled ("needs the desktop app"). Neither agent is required.
- **What a draft says.**
  - Explain, Investigate and Review say "Do not change any files". Fix asks for the smallest change. Test asks to run or propose tests.
  - Selected code and error messages are quoted in a fence that the quoted text cannot close, clipped at 4,000 characters.
  - The quote comes from the editor, so it can include unsaved edits.
- **Where the draft opens.** From a page such as Mission Control, the draft opens in Communication. From Ambient or Compact, Spectra switches to the Workspace layout so the console is visible.

## Keyboard shortcuts

**Ctrl+/** or **?** opens the list of every shortcut. It is generated from the same table (`src/ui/shortcuts.ts`) that the key handler uses, so the list cannot drift from what the keys do. Ctrl means Cmd on macOS.

New shortcuts:

| Keys | Does |
|---|---|
| Ctrl+/ · ? | List the shortcuts (also in the palette) |
| Ctrl+` | Show or hide the agent console |
| Ctrl+Shift+M | Show or hide Problems |
| Ctrl+, | View settings |
| Ctrl+B | Collapse or expand the sidebar (not while typing) |
| Alt+1 … Alt+9 | In the default layout, 1 to 4 open its [views](VIEWS.md) and 5 Guardian. In the classic layout: go to a workspace, in sidebar order, counting only the workspaces that work. Matched by physical key, so Alt-modified characters do not matter. |
| Ctrl+Alt+S | Move focus to Stop all agents, outlined. Press Enter to stop. |
| Shift+F10 · Menu | Context menu |

- **Ctrl+Alt+S moves focus only.** Stop all agents acts at once, with no confirmation, so a stray chord must not press it.
- **Plain keys** (`?`, Shift+F10, Ctrl+B) are left to text fields and the editor. Modifier shortcuts also work while typing.
- **When shortcuts pause:** while the palette, the setup guide, the shortcuts list or a menu is open.
- **Fix:** before this change, Ctrl+/ also focused the file search, because the search's "/" shortcut ignored modifiers.

## Verification

- **Unit tests:**
  - `contextual.test.ts`: actions per subject, read-only wording, fenced and located quotes, clipping;
  - `shortcuts.test.ts`: modifier versus plain keys while typing, Alt+digit by physical key, keys left alone, every handled command listed.
- **Context menus on the Linux desktop under Xvfb:**
  - Right-click on a Navigator row and on a star opened their menus.
  - Arrow keys and Enter on Claude Code's Explain wrote a draft ("Explain the file `app.py`: … Do not change any files."). Nothing was sent.
  - In the editor, with lines 2–4 selected: Monaco's menu showed "Ask an agent about this…", and Codex's Review drafted those lines in a fence.
  - A real check (`python3 -m py_compile` on a broken file, after Guardian's approval) produced a problem. Its menu offered Explain, Investigate and Fix, and Fix drafted the quoted error.
- **Shortcuts on the Linux desktop:**
  - Ctrl+/ opened the list.
  - Alt+5 opened Mission Control and Alt+2 Live Explorer.
  - Ctrl+Alt+S outlined and focused Stop all agents; the outline left with the focus.
  - Ctrl+` hid and showed the console, keeping its draft.
  - Ctrl+Shift+M opened Problems.
  - Shift+F10 opened the focused row's menu, and, with focus elsewhere, the selected star's.
- **Fixed during the check:**
  - A right-click's own focus change took focus back from a newly opened menu, so the arrow keys acted behind it.
  - Shift+F10 sent its event to the 3D view's container, which has no menu.
  - Ctrl+/ focused the search.
  - Escape did not close the shortcuts list once focus had left it.
- **Not exercised:**
  - Ctrl+, and Ctrl+B;
  - the Menu key;
  - a disabled "not installed" agent;
  - Ambient and Compact;
  - screen readers;
  - Windows and macOS. On macOS, Ctrl+Alt+S is Cmd+Option+S.
