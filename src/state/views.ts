import { create } from 'zustand';
import { WORKSPACES, useShell, useViewsShown, views_shown, type Workspace } from './shell';
import { surfaces } from '../ui/operating';
import { useDiagnostics } from './diagnostics';
import { useSpectra } from './store';

/**
 * The new layout: four views and Guardian over a map that stays on screen.
 * A view is only a frame around the existing workspaces: `useShell` still
 * holds the one current workspace, so every link, notice and command that
 * goes to a workspace works the same in both layouts.
 */
export type View = 'explorer' | 'agents' | 'review' | 'history' | 'guardian' | 'attention';

export interface ViewDef {
  id: View;
  label: string;
  tabs: readonly { workspace: Workspace; label: string }[];
}

export const VIEWS: readonly ViewDef[] = [
  {
    id: 'explorer',
    label: 'Explorer',
    tabs: [
      { workspace: 'explorer', label: 'Map and files' },
      { workspace: 'genesis', label: 'File changes' },
      { workspace: 'overview', label: 'Summary' },
    ],
  },
  {
    id: 'agents',
    label: 'Agents',
    tabs: [
      { workspace: 'communication', label: 'Conversations' },
      { workspace: 'mission', label: 'Assignments and handoffs' },
      { workspace: 'agents', label: 'Connections' },
    ],
  },
  { id: 'review', label: 'Review', tabs: [{ workspace: 'source-control', label: 'Review' }] },
  {
    id: 'history',
    label: 'History',
    tabs: [
      { workspace: 'timeline', label: 'Timeline' },
      { workspace: 'past-conversations', label: 'Conversations' },
      { workspace: 'file-history', label: 'Files' },
      { workspace: 'decisions', label: 'Decisions' },
      { workspace: 'replay', label: 'Replay' },
    ],
  },
  { id: 'guardian', label: 'Guardian', tabs: [{ workspace: 'guardian', label: 'Guardian' }] },
  { id: 'attention', label: 'Attention', tabs: [{ workspace: 'notifications', label: 'All notices' }] },
];

/** The rail's views. Guardian and Attention are in the title bar, on screen in every view. */
export const RAIL: readonly View[] = ['explorer', 'agents', 'review', 'history'];
/** Alt+1 … Alt+5. */
export const NUMBERED: readonly View[] = [...RAIL, 'guardian'];

export const view_of = (w: Workspace): ViewDef => VIEWS.find((v) => v.tabs.some((t) => t.workspace === w)) ?? VIEWS[0];

/** What a workspace is called in the new layout, such as "Agents · Connections". */
export function place_name(w: Workspace): string {
  const v = view_of(w);
  const tab = v.tabs.find((t) => t.workspace === w);
  return v.tabs.length > 1 && tab ? `${v.label} · ${tab.label}` : v.label;
}

/** A page's title: its tab's name in the new layout, so the two always agree. */
export function usePageTitle(classic: string): string {
  const views = useViewsShown();
  const workspace = useShell((s) => s.workspace);
  const { tabs } = view_of(workspace);
  return (views && tabs.length > 1 && tabs.find((t) => t.workspace === workspace)?.label) || classic;
}

export const WIDTHS = ['narrow', 'half', 'full'] as const;
export type PanelWidth = (typeof WIDTHS)[number];

const DEFAULT_WIDTH: Record<View, PanelWidth> = {
  explorer: 'half',
  agents: 'narrow',
  review: 'half',
  history: 'narrow',
  guardian: 'half',
  attention: 'half',
};

/** Under this there is no room for both: the panel takes the whole width, and Explorer shows the map. */
export const ONE_AT_A_TIME = 820;

/** The panel's width in pixels, in a window area `room` pixels wide. */
export function panel_pixels(width: PanelWidth, room: number): number {
  if (width === 'full' || room < ONE_AT_A_TIME) return room;
  return width === 'half' ? Math.round(room * 0.52) : room < 1120 ? 360 : 400;
}

export const REVIEW_STEPS = [
  { id: 'changes', label: 'Changes' },
  { id: 'checks', label: 'Checks' },
  { id: 'commit', label: 'Commit' },
  { id: 'pr', label: 'Pull request' },
  { id: 'ready', label: 'Ready to merge' },
] as const;
export type ReviewStep = (typeof REVIEW_STEPS)[number]['id'];

interface Saved {
  widths: Partial<Record<View, PanelWidth>>;
  /** The tab each view was left on. */
  tabs: Partial<Record<View, Workspace>>;
  /** The repository as a list in the map's place. */
  list: boolean;
}

const KEY = 'spectra.views.v1';

export function parse_views(raw: string | null): Saved {
  const out: Saved = { widths: {}, tabs: {}, list: false };
  try {
    const v = JSON.parse(raw ?? '{}') as { widths?: Record<string, unknown>; tabs?: Record<string, unknown>; list?: unknown };
    out.list = v?.list === true;
    for (const { id, tabs } of VIEWS) {
      const width = v?.widths?.[id];
      if (WIDTHS.includes(width as PanelWidth)) out.widths[id] = width as PanelWidth;
      const tab = v?.tabs?.[id];
      if (WORKSPACES.includes(tab as Workspace) && tabs.some((t) => t.workspace === tab)) out.tabs[id] = tab as Workspace;
    }
  } catch {
    /* Unreadable: the defaults. */
  }
  return out;
}

interface ViewsState extends Saved {
  /** Not saved: a new launch starts a review at its first step. */
  ciTarget?: { repoId: string; pr?: number; visit: number };
  step: ReviewStep;
  set_step(step: ReviewStep): void;
  /** Whether what is on screen covers the map; the app sets it. */
  mapHidden: boolean;
  set_list(list: boolean): void;
  set_width(view: View, width: PanelWidth): void;
  width_of(view: View): PanelWidth;
  /** Open a view on the tab it was left on. */
  open(view: View): void;
}

export const useViews = create<ViewsState>((set, get) => {
  const save = () => {
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify({ widths: get().widths, tabs: get().tabs, list: get().list }));
    } catch {
      /* Storage unavailable: kept for this session. */
    }
  };
  // However a workspace was reached, its view remembers it.
  useShell.subscribe((s, p) => {
    if (s.workspace === p.workspace) return;
    set({ tabs: { ...get().tabs, [view_of(s.workspace).id]: s.workspace } });
    save();
  });
  let saved: Saved = { widths: {}, tabs: {}, list: false };
  try {
    saved = parse_views(globalThis.localStorage?.getItem(KEY) ?? null);
  } catch {
    /* Storage unavailable. */
  }
  return {
    ...saved,
    step: 'changes',
    mapHidden: false,
    set_step: (step) => set({ step, ciTarget: undefined }),
    set_list(list) {
      set({ list });
      save();
    },
    set_width(view, width) {
      set({ widths: { ...get().widths, [view]: width } });
      save();
    },
    // Workflows and a job's failure sit side by side, so that step has the whole width until another is chosen.
    width_of: (view) => get().widths[view] ?? (view === 'review' && get().step === 'checks' ? 'full' : DEFAULT_WIDTH[view]),
    open(view) {
      const def = VIEWS.find((v) => v.id === view)!;
      useShell.getState().go(get().tabs[view] ?? def.tabs[0].workspace);
    },
  };
});

/** The new layout shows the map beside the open panel: something can move it without leaving the view. */
export const map_beside = () => views_shown() && !useViews.getState().mapHidden;

/** Show or hide Problems. It sits by the map, so it is opened where the map is on screen. */
export function show_problems(open: boolean) {
  const navigation = surfaces(useSpectra.getState().prefs.operating).navigation;
  if (open && navigation && useViews.getState().mapHidden) useShell.getState().go('explorer');
  useDiagnostics.getState().set_panel(open);
}
