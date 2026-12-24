import { create } from 'zustand';
import { DEFAULT_PANELS, parse_panels, type PanelPrefs } from '../ui/layout';
import { is_operating, type Operating } from '../ui/operating';
import { useShell } from './shell';
import { useSpectra } from './store';

/**
 * Named workspace layouts (master brief §34): the operating layout, panel
 * sizes and docks, and whether the sidebar is collapsed, saved under a name
 * on this computer and applied in one step. The current layout already
 * persists between launches; these are layouts to switch between.
 */
export interface SavedLayout {
  name: string;
  operating: Operating;
  panels: PanelPrefs;
  sidebarCollapsed: boolean;
  savedAt: number;
}

const KEY = 'spectra.layouts.v1';
export const MAX_LAYOUTS = 12;
const MAX_NAME = 40;

/** A usable layout name: single-line, trimmed, at most 40 characters; '' when none is left. */
export function clean_name(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function parse_layouts(raw: string | null): SavedLayout[] {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(v)) return [];
  const out: SavedLayout[] = [];
  for (const x of v) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const name = typeof o.name === 'string' ? clean_name(o.name) : '';
    if (!name || !is_operating(o.operating) || out.some((l) => same(l.name, name))) continue;
    out.push({
      name,
      operating: o.operating,
      panels: parse_panels(o.panels),
      sidebarCollapsed: o.sidebarCollapsed === true,
      savedAt: typeof o.savedAt === 'number' ? o.savedAt : 0,
    });
    if (out.length >= MAX_LAYOUTS) break;
  }
  return out;
}

/** Save under a name: a layout with the same name (case ignored) is replaced in place. */
export function upsert(list: SavedLayout[], layout: SavedLayout): SavedLayout[] | string {
  const at = list.findIndex((l) => same(l.name, layout.name));
  if (at >= 0) return list.map((l, i) => (i === at ? layout : l));
  if (list.length >= MAX_LAYOUTS) return `At most ${MAX_LAYOUTS} layouts can be saved; delete one first.`;
  return [...list, layout];
}

function snapshot(name: string): SavedLayout {
  const { prefs } = useSpectra.getState();
  return {
    name,
    operating: prefs.operating,
    panels: { ...prefs.panels },
    sidebarCollapsed: useShell.getState().collapsed,
    savedAt: Date.now(),
  };
}

function apply_layout(l: Pick<SavedLayout, 'operating' | 'panels' | 'sidebarCollapsed'>) {
  useSpectra.getState().set_prefs({ operating: l.operating, panels: { ...l.panels } });
  useShell.getState().set_collapsed(l.sidebarCollapsed);
}

interface LayoutsState {
  items: SavedLayout[];
  /** Save the current layout; returns an error message, or null. */
  save(name: string): string | null;
  apply(name: string): void;
  remove(name: string): void;
  /** Spectra's default layout (saved layouts are kept). */
  reset(): void;
}

const persist = (items: SavedLayout[]) => {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(items));
  } catch {
    /* Storage full or unavailable: the layouts stay for this session. */
  }
};

export const useLayouts = create<LayoutsState>((set, get) => ({
  items: (() => {
    try {
      return parse_layouts(globalThis.localStorage?.getItem(KEY) ?? null);
    } catch {
      return [];
    }
  })(),
  save(raw) {
    const name = clean_name(raw);
    if (!name) return 'Give the layout a name.';
    const next = upsert(get().items, snapshot(name));
    if (typeof next === 'string') return next;
    persist(next);
    set({ items: next });
    return null;
  },
  apply(name) {
    const l = get().items.find((x) => same(x.name, name));
    if (l) apply_layout(l);
  },
  remove(name) {
    const next = get().items.filter((x) => !same(x.name, name));
    persist(next);
    set({ items: next });
  },
  reset() {
    apply_layout({ operating: 'workspace', panels: DEFAULT_PANELS, sidebarCollapsed: false });
  },
}));
