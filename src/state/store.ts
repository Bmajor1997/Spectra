import { DEFAULT_PANELS, parsePanels, type PanelPrefs } from '../ui/layout';
import { isOperating, type Operating } from '../ui/operating';
import { create } from 'zustand';
import type { OpenedRepository, SourceFile } from '../bridge/types';
import { NavHistory } from '../scene/history';
import { draftKey, getDraft } from './drafts';
import { ActivityField } from '../scene/activity';
import type { Density, VizMode } from '../scene/detail';
import { SceneModel } from '../scene/model';
import { PREF_KEY } from './displayPrefs';

export interface Preferences {
  reducedMotion: boolean;
  glow: number; // 0..1.5 multiplier
  starScale: number; // 0.6..1.8
  highContrast: boolean;
  showLabels: boolean;
  pauseAnimation: boolean;
  /** Workspace panel widths and inspector visibility (see ui/layout.ts). */
  panels: PanelPrefs;
  /** How many stars the overview shows before folders must be opened. */
  density: Density;
  /** Overall application layout (see ui/operating.ts). */
  operating: Operating;
  /** Keep the compact monitor above other windows (user-controlled; compact only). */
  alwaysOnTop: boolean;
}


function systemReducedMotion(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function loadPrefs(): Preferences {
  const defaults: Preferences = {
    reducedMotion: systemReducedMotion(),
    glow: 1,
    starScale: 1,
    highContrast: false,
    showLabels: true,
    pauseAnimation: false,
    panels: DEFAULT_PANELS,
    density: 'balanced',
    operating: 'workspace',
    alwaysOnTop: false,
  };
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (!raw) return defaults;
    const saved = JSON.parse(raw) as Partial<Preferences>;
    return {
      ...defaults,
      ...saved,
      panels: parsePanels(saved.panels),
      operating: isOperating(saved.operating) ? saved.operating : defaults.operating,
    };
  } catch {
    return defaults;
  }
}

/** `quiet`: move the camera only, without switching to Live Explorer or opening the file (Replay's follow). */
type CameraRequest = { kind: 'focus'; index: number; seq: number; quiet?: boolean } | { kind: 'overview'; seq: number };

interface SpectraState {
  repoId: string | null;
  model: SceneModel | null;
  loading: boolean;
  error: string | null;
  focus: number;
  selected: number | null;
  hovered: number | null;
  history: NavHistory | null;
  historyVersion: number;
  camera: CameraRequest | null;
  source: SourceView | null;
  /** Files kept open beside the active source view (equal-width panels). */
  beside: SourceView[];
  /** Recently opened files of the active source view, newest first (editor tabs). */
  tabs: string[];
  prefs: Preferences;
  /** Visualization mode; remembered per repository. */
  mode: VizMode;
  /** Folders the user opened explicitly (navigator), beyond semantic zoom. */
  expanded: ReadonlySet<number>;
  /** Real activity on stars (agent events, diagnostics), with decay. Mutable; see `activityVersion`. */
  activity: ActivityField;
  activityVersion: number;

  setRepository(r: OpenedRepository, refresh?: boolean): void;
  setLoading(l: boolean): void;
  setError(e: string | null): void;
  /**
   * Open a repository. Only the latest open request applies its result, error
   * and loading completion; an older, slower open finishing later is ignored.
   */
  openRepository(open: Promise<OpenedRepository | null>, refresh?: boolean): Promise<void>;
  /** Focus a folder (semantic zoom) or the folder containing a file. */
  focusNode(index: number, opts?: { record?: boolean; quiet?: boolean }): void;
  select(index: number | null): void;
  hover(index: number | null): void;
  back(): void;
  forward(): void;
  overview(): void;
  setSource(s: SpectraState['source']): void;
  /** The file whose source view shows what changed, instead of its text (ui/WhatChanged). Opening or closing a file ends it. */
  comparing: string | null;
  compare(path: string | null): void;
  /** Keep the active file open beside the next one. */
  keepBeside(): void;
  closeBeside(path: string): void;
  /** Remove a file from the tab strip (its editor and unsaved edits are untouched). */
  closeTab(path: string): void;
  /**
   * Load a file into the source panel. A result is applied only if the same
   * request is still current (panel not closed, no newer file, same repo).
   */
  openSource(index: number, read: (repoId: string, path: string) => Promise<SourceFile>): Promise<void>;
  setPrefs(p: Partial<Preferences>): void;
  setMode(mode: VizMode): void;
  toggleExpanded(index: number): void;
  /** Record a real event against a star (by path). Unknown paths are ignored. */
  recordActivity(path: string, kind: Parameters<ActivityField['record']>[1], actor?: Parameters<ActivityField['record']>[3]): void;
}

const MAX_TABS = 12;

/**
 * Put `path` first in the tab strip. Past MAX_TABS the oldest tab without
 * unsaved edits leaves; tabs with edits never do, even if the strip grows.
 */
export function withTab(tabs: string[], path: string, unsaved: (path: string) => boolean): string[] {
  const next = [path, ...tabs.filter((t) => t !== path)];
  for (let i = next.length - 1; next.length > MAX_TABS && i > 0; i--) if (!unsaved(next[i])) next.splice(i, 1);
  return next;
}

/** A source panel's content plus the identity of the request that produced it. */
interface SourceView {
  repoId: string;
  requestId: number;
  path: string;
  file: SourceFile | null;
  error: string | null;
  loading: boolean;
}

/** Per-repository view state, keyed by the repository root (like the camera). */
interface RepoView {
  focus: string;
  selected: string | null;
  mode?: VizMode;
  expanded?: string[];
}
const MODES: VizMode[] = ['universe', 'focus', 'detail'];
const viewKey = (root: string) => `spectra.view.v1:${root}`;

function loadView(root: string): RepoView | null {
  try {
    const raw = localStorage.getItem(viewKey(root));
    return raw ? (JSON.parse(raw) as RepoView) : null;
  } catch {
    return null;
  }
}

function saveView(model: SceneModel, s: Pick<SpectraState, 'focus' | 'selected' | 'mode' | 'expanded'>) {
  try {
    const v: RepoView = {
      focus: model.nodes[s.focus]?.path ?? '',
      selected: s.selected === null ? null : (model.nodes[s.selected]?.path ?? null),
      mode: s.mode,
      expanded: [...s.expanded].map((i) => model.nodes[i]?.path).filter((p): p is string => p !== undefined),
    };
    localStorage.setItem(viewKey(model.scene.repo.root), JSON.stringify(v));
  } catch {
    /* storage unavailable: view state is session-only */
  }
}


let seq = 0;
let sourceRequests = 0;
let openRequests = 0;

export const useSpectra = create<SpectraState>((set, get) => ({
  repoId: null,
  model: null,
  loading: false,
  error: null,
  focus: 0,
  selected: null,
  hovered: null,
  history: null,
  historyVersion: 0,
  camera: null,
  source: null,
  tabs: [],
  beside: [],
  prefs: loadPrefs(),
  mode: 'focus',
  expanded: new Set(),
  activity: new ActivityField(),
  activityVersion: 0,

  setRepository(r, refresh = false) {
    const model = new SceneModel(r.scene);
    // Source views use paths and request IDs, not the old scene's node indices.
    const current = get();
    const sameRoot = refresh && current.repoId === r.repoId && current.model?.scene.repo.root === r.scene.repo.root;
    // Restore where the user was in this repository, if those paths still exist.
    const view = loadView(r.scene.repo.root);
    const focusIndex = view ? model.byPath.get(view.focus) : undefined;
    const focus = focusIndex !== undefined && model.nodes[focusIndex].kind !== 'file' ? focusIndex : 0;
    const selectedIndex = view?.selected != null ? model.byPath.get(view.selected) : undefined;
    const expanded = new Set<number>();
    for (const p of view?.expanded ?? []) {
      const i = model.byPath.get(p);
      if (i !== undefined && model.nodes[i].kind !== 'file') expanded.add(i);
    }
    // A rescan of the open repository (watcher, Git operation) keeps activity and navigation history.
    const previous = sameRoot ? current.model : null;
    if (previous) get().activity.remap((i) => model.byPath.get(previous.nodes[i].path));
    else get().activity.clear();
    set({
      mode: view?.mode && MODES.includes(view.mode) ? view.mode : 'focus',
      expanded,
      repoId: r.repoId,
      model,
      focus,
      selected: selectedIndex ?? null,
      hovered: null,
      history: previous && current.history ? current.history : new NavHistory(model.nodes[focus].path),
      historyVersion: previous ? current.historyVersion + 1 : 0,
      source: sameRoot ? current.source : null,
      comparing: sameRoot ? current.comparing : null,
      tabs: sameRoot ? current.tabs : [],
      beside: sameRoot ? current.beside : [],
      error: null,
      camera: null,
    });
  },
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),
  async openRepository(open, refresh = false) {
    const request = ++openRequests;
    const current = () => request === openRequests;
    set({ loading: true });
    try {
      const r = await open;
      if (current() && r) get().setRepository(r, refresh);
    } catch (e) {
      if (current()) set({ error: String((e as Error)?.message ?? e) });
    } finally {
      if (current()) set({ loading: false });
    }
  },

  focusNode(index, opts) {
    const { model, history } = get();
    if (!model) return;
    const n = model.nodes[index];
    // A menu, a link or an agent's position can hold a number from before a rescan that removed files.
    if (!n) return;
    const folder = n.kind === 'file' ? (n.parent ?? 0) : index;
    if (opts?.record !== false) history?.push(model.nodes[folder]?.path ?? '');
    set((s) => ({
      focus: folder,
      selected: index,
      camera: { kind: 'focus', index, seq: ++seq, quiet: opts?.quiet },
      historyVersion: s.historyVersion + 1,
    }));
  },
  // As in focusNode: a number the open repository no longer has selects nothing.
  select: (selected) => set((s) => ({ selected: selected !== null && s.model && !s.model.nodes[selected] ? null : selected })),
  hover: (hovered) => set((s) => ({ hovered: hovered !== null && s.model && !s.model.nodes[hovered] ? null : hovered })),
  back() {
    const { history, model } = get();
    const p = history?.back();
    if (p == null || !model) return;
    const i = model.byPath.get(p);
    if (i !== undefined) get().focusNode(i, { record: false });
  },
  forward() {
    const { history, model } = get();
    const p = history?.forward();
    if (p == null || !model) return;
    const i = model.byPath.get(p);
    if (i !== undefined) get().focusNode(i, { record: false });
  },
  overview() {
    const { history } = get();
    history?.push('');
    set((s) => ({ focus: 0, selected: null, camera: { kind: 'overview', seq: ++seq }, historyVersion: s.historyVersion + 1 }));
  },
  setSource: (source) => set({ source, comparing: null }),
  comparing: null,
  compare: (comparing) => set({ comparing }),
  keepBeside() {
    const { source, beside } = get();
    if (!source?.file) return;
    const rest = beside.filter((b) => b.path !== source.path);
    set({ beside: [...rest, source], source: null });
  },
  closeBeside: (path) => set((s) => ({ beside: s.beside.filter((b) => b.path !== path) })),
  closeTab: (path) => set((s) => ({ tabs: s.tabs.filter((t) => t !== path) })),
  async openSource(index, read) {
    const { model, repoId } = get();
    if (!model || !repoId || !model.nodes[index]) return;
    const path = model.nodes[index].path;
    // Opened to be read (at a line, for a problem): also when it is on screen as what changed.
    set({ comparing: null });
    // Already open: keep the panel (and any unsaved edits); it watches the disk itself.
    const open = get().source;
    if (open && open.repoId === repoId && open.path === path && (open.file || open.loading)) return;
    // Kept open beside: one editor per file, so its unsaved edits have one home.
    if (get().beside.some((b) => b.repoId === repoId && b.path === path)) return;
    // Files kept beside have no tab: their panel is already on screen.
    if (model.nodes[index].kind === 'file') set((s) => ({ tabs: withTab(s.tabs, path, (t) => !!getDraft(draftKey(repoId, t))) }));
    const base = { repoId, requestId: ++sourceRequests, path };
    set({ source: { ...base, file: null, error: null, loading: true } });
    const current = () => {
      const s = get();
      return s.repoId === repoId && s.source?.requestId === base.requestId;
    };
    try {
      const file = await read(repoId, path);
      if (current()) set({ source: { ...base, file, error: null, loading: false } });
    } catch (e) {
      if (current()) set({ source: { ...base, file: null, error: String((e as Error)?.message ?? e), loading: false } });
    }
  },
  setPrefs(p) {
    const prefs = { ...get().prefs, ...p };
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
    } catch {
      /* storage unavailable: preferences remain session-only */
    }
    set({ prefs });
  },
  setMode: (mode) => set({ mode }),
  toggleExpanded(index) {
    const { model, expanded } = get();
    if (!model?.nodes[index] || model.nodes[index].kind === 'file') return;
    const next = new Set(expanded);
    if (!next.delete(index)) next.add(index);
    set({ expanded: next });
  },
  recordActivity(path, kind, actor) {
    const { model, activity } = get();
    const i = model?.byPath.get(path);
    if (i === undefined) return;
    activity.record(i, kind, performance.now() / 1000, actor);
    set((s) => ({ activityVersion: s.activityVersion + 1 }));
  },
}));

// Remember focus and selection per repository so switching back resumes where the user was.
useSpectra.subscribe((s, prev) => {
  if (
    s.model &&
    s.model === prev.model &&
    (s.focus !== prev.focus || s.selected !== prev.selected || s.mode !== prev.mode || s.expanded !== prev.expanded)
  ) {
    saveView(s.model, s);
  }
});
