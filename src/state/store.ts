import { DEFAULT_PANELS, type PanelPrefs } from "../ui/layout";
import { create } from "zustand";
import type { OpenedRepository, SourceFile } from "../bridge/types";
import { NavHistory } from "../scene/history";
import { SceneModel } from "../scene/model";

export interface Preferences {
  reducedMotion: boolean;
  glow: number; // 0..1.5 multiplier
  starScale: number; // 0.6..1.8
  highContrast: boolean;
  showLabels: boolean;
  pauseAnimation: boolean;
  /** Workspace panel widths and inspector visibility (see ui/layout.ts). */
  panels: PanelPrefs;
}

const PREF_KEY = "spectra.preferences.v1";

function systemReducedMotion(): boolean {
  return (
    typeof matchMedia !== "undefined" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );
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
  };
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (!raw) return defaults;
    const saved = JSON.parse(raw) as Partial<Preferences>;
    return {
      ...defaults,
      ...saved,
      panels: { ...DEFAULT_PANELS, ...saved.panels },
    };
  } catch {
    return defaults;
  }
}

type CameraRequest =
  | { kind: "focus"; index: number; seq: number }
  | { kind: "overview"; seq: number };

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
  prefs: Preferences;

  setRepository(r: OpenedRepository): void;
  setLoading(l: boolean): void;
  setError(e: string | null): void;
  /**
   * Open a repository. Only the latest open request applies its result, error
   * and loading completion; an older, slower open finishing later is ignored.
   */
  openRepository(open: Promise<OpenedRepository | null>): Promise<void>;
  /** Focus a folder (semantic zoom) or the folder containing a file. */
  focusNode(index: number, opts?: { record?: boolean }): void;
  select(index: number | null): void;
  hover(index: number | null): void;
  back(): void;
  forward(): void;
  overview(): void;
  setSource(s: SpectraState["source"]): void;
  /**
   * Load a file into the source panel. A result is applied only if the same
   * request is still current (panel not closed, no newer file, same repo).
   */
  openSource(
    index: number,
    read: (repoId: string, path: string) => Promise<SourceFile>,
  ): Promise<void>;
  setPrefs(p: Partial<Preferences>): void;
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
}
const viewKey = (root: string) => `spectra.view.v1:${root}`;

function loadView(root: string): RepoView | null {
  try {
    const raw = localStorage.getItem(viewKey(root));
    return raw ? (JSON.parse(raw) as RepoView) : null;
  } catch {
    return null;
  }
}

function saveView(model: SceneModel, focus: number, selected: number | null) {
  try {
    const v: RepoView = {
      focus: model.nodes[focus]?.path ?? "",
      selected:
        selected === null ? null : (model.nodes[selected]?.path ?? null),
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
  prefs: loadPrefs(),

  setRepository(r) {
    const model = new SceneModel(r.scene);
    // Restore where the user was in this repository, if those paths still exist.
    const view = loadView(r.scene.repo.root);
    const focusIndex = view ? model.byPath.get(view.focus) : undefined;
    const focus =
      focusIndex !== undefined && model.nodes[focusIndex].kind !== "file"
        ? focusIndex
        : 0;
    const selectedIndex =
      view?.selected != null ? model.byPath.get(view.selected) : undefined;
    set({
      repoId: r.repoId,
      model,
      focus,
      selected: selectedIndex ?? null,
      hovered: null,
      history: new NavHistory(model.nodes[focus].path),
      historyVersion: 0,
      source: null,
      error: null,
      camera: null,
    });
  },
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),
  async openRepository(open) {
    const request = ++openRequests;
    const current = () => request === openRequests;
    set({ loading: true });
    try {
      const r = await open;
      if (current() && r) get().setRepository(r);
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
    const folder = n.kind === "file" ? (n.parent ?? 0) : index;
    if (opts?.record !== false) history?.push(model.nodes[folder].path);
    set((s) => ({
      focus: folder,
      selected: index,
      camera: { kind: "focus", index, seq: ++seq },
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
    history?.push("");
    set((s) => ({
      focus: 0,
      selected: null,
      camera: { kind: "overview", seq: ++seq },
      historyVersion: s.historyVersion + 1,
    }));
  },
  setSource: (source) => set({ source }),
  async openSource(index, read) {
    const { model, repoId } = get();
    if (!model || !repoId || !model.nodes[index]) return;
    const path = model.nodes[index].path;
    const base = { repoId, requestId: ++sourceRequests, path };
    set({ source: { ...base, file: null, error: null, loading: true } });
    const current = () => {
      const s = get();
      return s.repoId === repoId && s.source?.requestId === base.requestId;
    };
    try {
      const file = await read(repoId, path);
      if (current())
        set({ source: { ...base, file, error: null, loading: false } });
    } catch (e) {
      if (current())
        set({
          source: {
            ...base,
            file: null,
            error: String((e as Error)?.message ?? e),
            loading: false,
          },
        });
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
}));

// Remember focus and selection per repository so switching back resumes where the user was.
useSpectra.subscribe((s, prev) => {
  if (
    s.model &&
    s.model === prev.model &&
    (s.focus !== prev.focus || s.selected !== prev.selected)
  ) {
    saveView(s.model, s.focus, s.selected);
  }
});
