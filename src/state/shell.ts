import { create } from 'zustand';
import { surfaces } from '../ui/operating';
import { useSpectra } from './store';

/**
 * Which workspace the desktop shell shows. Switching workspaces never
 * unmounts Live Explorer, the source panels or the agent console, so agent
 * sessions, unsaved edits and repository state survive navigation.
 */
export const WORKSPACES = [
  'overview',
  'explorer',
  'communication',
  'genesis',
  'source-control',
  'mission',
  'guardian',
  'agents',
  'timeline',
  'past-conversations',
  'file-history',
  'decisions',
  'replay',
  'notifications',
] as const;
export type Workspace = (typeof WORKSPACES)[number];

/** Workspaces that are not implemented yet. They open an honest status page. */
export const PLANNED: ReadonlySet<Workspace> = new Set<Workspace>();

/** Workspaces drawn over Live Explorer instead of using its stage. */
export const is_page = (w: Workspace) => w !== 'explorer' && w !== 'communication' && w !== 'replay';

/**
 * Workspaces that do not show the agent console: pages cover it, and Replay shows the past,
 * where nothing can be sent. In the new layout conversations have one place, the Agents view.
 */
export const hides_console = (w: Workspace, views = useShell.getState().views) =>
  views ? w !== 'communication' : is_page(w) || w === 'replay';

interface ShellPrefs {
  workspace: Workspace;
  collapsed: boolean;
  /** The new layout: four views beside a permanent map (state/views.ts). On unless turned off in Settings. */
  views: boolean;
}

const KEY = 'spectra.shell.v1';
const DEFAULTS: ShellPrefs = { workspace: 'explorer', collapsed: false, views: true };

/** Validate stored preferences; anything unknown falls back to the defaults. */
export function parse_shell(raw: string | null): ShellPrefs {
  try {
    const v = JSON.parse(raw ?? '{}') as Partial<Record<keyof ShellPrefs, unknown>>;
    return {
      workspace: WORKSPACES.includes(v.workspace as Workspace) ? (v.workspace as Workspace) : DEFAULTS.workspace,
      collapsed: typeof v.collapsed === 'boolean' ? v.collapsed : DEFAULTS.collapsed,
      // Preferences saved before the new layout existed have no choice in them, so they get it too.
      views: v.views !== false,
    };
  } catch {
    return DEFAULTS;
  }
}

function load(): ShellPrefs {
  try {
    return parse_shell(globalThis.localStorage?.getItem(KEY) ?? null);
  } catch {
    return DEFAULTS;
  }
}

interface ShellState extends ShellPrefs {
  go(workspace: Workspace): void;
  set_collapsed(collapsed: boolean): void;
  set_views(views: boolean): void;
}

export const useShell = create<ShellState>((set, get) => {
  const save = () => {
    const { workspace, collapsed, views } = get();
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify({ workspace, collapsed, views }));
    } catch {
      // Storage can be unavailable (private mode, quota); navigation still works.
    }
  };
  return {
    ...load(),
    go(workspace) {
      set({ workspace });
      save();
    },
    set_collapsed(collapsed) {
      set({ collapsed });
      save();
    },
    set_views(views) {
      set({ views });
      save();
    },
  };
});

/** The new layout is on screen: chosen, and not replaced by Ambient or Compact, which have neither views nor panels. */
export const views_shown = () => useShell.getState().views && surfaces(useSpectra.getState().prefs.operating).navigation;
export function useViewsShown(): boolean {
  const navigation = useSpectra((s) => surfaces(s.prefs.operating).navigation);
  return useShell((s) => s.views) && navigation;
}
