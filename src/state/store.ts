import { create } from 'zustand';
import type { OpenedRepository, SourceFile } from '../bridge/types';
import { NavHistory } from '../scene/history';
import { SceneModel } from '../scene/model';

export interface Preferences {
  reducedMotion: boolean;
  glow: number; // 0..1.5 multiplier
  starScale: number; // 0.6..1.8
  highContrast: boolean;
  showLabels: boolean;
  pauseAnimation: boolean;
}

const PREF_KEY = 'spectra.preferences.v1';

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
  };
  try {
    const raw = localStorage.getItem(PREF_KEY);
    return raw ? { ...defaults, ...JSON.parse(raw) } : defaults;
  } catch {
    return defaults;
  }
}

export type CameraRequest = { kind: 'focus'; index: number; seq: number } | { kind: 'overview'; seq: number };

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
  source: { path: string; file: SourceFile | null; error: string | null; loading: boolean } | null;
  prefs: Preferences;

  setRepository(r: OpenedRepository): void;
  setLoading(l: boolean): void;
  setError(e: string | null): void;
  /** Focus a folder (semantic zoom) or the folder containing a file. */
  focusNode(index: number, opts?: { record?: boolean }): void;
  select(index: number | null): void;
  hover(index: number | null): void;
  back(): void;
  forward(): void;
  overview(): void;
  setSource(s: SpectraState['source']): void;
  setPrefs(p: Partial<Preferences>): void;
}

let seq = 0;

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
  prefs: loadPrefs(),

  setRepository(r) {
    const model = new SceneModel(r.scene);
    set({
      repoId: r.repoId,
      model,
      focus: 0,
      selected: null,
      hovered: null,
      history: new NavHistory(''),
      historyVersion: 0,
      source: null,
      error: null,
      camera: { kind: 'overview', seq: ++seq },
    });
  },
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),

  focusNode(index, opts) {
    const { model, history } = get();
    if (!model) return;
    const n = model.nodes[index];
    const folder = n.kind === 'file' ? (n.parent ?? 0) : index;
    if (opts?.record !== false) history?.push(model.nodes[folder].path);
    set((s) => ({
      focus: folder,
      selected: index,
      camera: { kind: 'focus', index, seq: ++seq },
      historyVersion: s.historyVersion + 1,
    }));
  },
  select: (selected) => set({ selected }),
  hover: (hovered) => set({ hovered }),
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
  setSource: (source) => set({ source }),
  setPrefs(p) {
    const prefs = { ...get().prefs, ...p };
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
    } catch {
      /* storage unavailable: preferences remain session-only */
    }
    set({ prefs });
  },
}));
