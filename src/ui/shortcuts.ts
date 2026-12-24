/**
 * Keyboard shortcuts (master brief §34). One list drives both the global
 * handler (`command_for`) and the shortcuts reference, so the reference
 * cannot drift from what the keys do. Ctrl means Cmd on macOS.
 */
export type ShortcutCommand =
  | 'shortcuts'
  | 'console'
  | 'problems'
  | 'settings'
  | 'sidebar'
  | 'emergency'
  | 'menu'
  | `workspace-${number}`;

export interface Shortcut {
  keys: string;
  what: string;
  group: 'General' | 'Workspaces' | 'Live Explorer' | 'Editor' | 'Menus';
  /** Handled here; the others are listed for reference and handled where they apply. */
  command?: ShortcutCommand;
}

export const SHORTCUTS: Shortcut[] = [
  { keys: 'Ctrl+K · Ctrl+Shift+P', what: 'Search everything and run commands', group: 'General' },
  { keys: 'Ctrl+P · /', what: 'Search files and folders', group: 'General' },
  { keys: 'Ctrl+Shift+F', what: 'Search the text of files', group: 'General' },
  { keys: 'Ctrl+/ · ?', what: 'This list of shortcuts', group: 'General', command: 'shortcuts' },
  { keys: 'Ctrl+`', what: 'Show or hide the agent console', group: 'General', command: 'console' },
  { keys: 'Ctrl+Shift+M', what: 'Show or hide Problems', group: 'General', command: 'problems' },
  { keys: 'Ctrl+,', what: 'View settings', group: 'General', command: 'settings' },
  { keys: 'Ctrl+B', what: 'Collapse or expand the sidebar', group: 'General', command: 'sidebar' },
  {
    keys: 'Ctrl+Alt+S',
    what: 'Move focus to Stop all agents (press Enter to stop)',
    group: 'General',
    command: 'emergency',
  },
  { keys: 'F8 · Shift+F8', what: 'Next or previous problem', group: 'General' },
  { keys: 'Alt+1 … Alt+9', what: 'Go to a workspace, in sidebar order (new layout: 1 to 4 its views, 5 Guardian)', group: 'Workspaces' },

  { keys: 'Alt+← · Alt+→', what: 'Back and forward', group: 'Live Explorer' },
  { keys: 'Home', what: 'Overview of the repository', group: 'Live Explorer' },
  { keys: 'Backspace', what: 'Up one folder', group: 'Live Explorer' },
  { keys: '[ · ]', what: 'Previous or next star in the folder', group: 'Live Explorer' },
  { keys: 'Enter', what: 'Open the selected file, or explore the selected folder', group: 'Live Explorer' },
  { keys: 'F', what: 'Fly to the selected star', group: 'Live Explorer' },
  { keys: 'Escape', what: 'Close the source view, then clear the selection', group: 'Live Explorer' },
  { keys: 'Ctrl+S', what: 'Save the file being edited', group: 'Editor' },
  {
    keys: 'Shift+F10 · Menu',
    what: 'Context menu of the selected star or focused item',
    group: 'Menus',
    command: 'menu',
  },
  { keys: 'Right-click', what: 'Context menu: stars, Navigator, Problems, code, changed files, history', group: 'Menus' },
];

interface Keys {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/**
 * The command for a key press, or null. `typing`: focus is in a text field or
 * the editor, where only modifier shortcuts apply.
 */
export function command_for(e: Keys, typing: boolean): ShortcutCommand | null {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (mod && !e.altKey && !e.shiftKey && k === '/') return 'shortcuts';
  if (!mod && !e.altKey && e.key === '?' && !typing) return 'shortcuts';
  if (mod && !e.altKey && !e.shiftKey && (e.key === '`' || e.code === 'Backquote')) return 'console';
  if (mod && e.shiftKey && !e.altKey && k === 'm') return 'problems';
  if (mod && !e.shiftKey && !e.altKey && e.key === ',') return 'settings';
  if (mod && !e.shiftKey && !e.altKey && k === 'b' && !typing) return 'sidebar';
  if (mod && e.altKey && !e.shiftKey && (k === 's' || e.code === 'KeyS')) return 'emergency';
  if (!mod && e.shiftKey && !e.altKey && e.key === 'F10' && !typing) return 'menu';
  if (!mod && !e.altKey && !e.shiftKey && e.key === 'ContextMenu' && !typing) return 'menu';
  // Alt+digit by physical key: on some layouts Alt changes the character produced.
  const digit = /^Digit([1-9])$/.exec(e.code ?? '');
  if (e.altKey && !mod && !e.shiftKey && digit) return `workspace-${Number(digit[1])}`;
  return null;
}
