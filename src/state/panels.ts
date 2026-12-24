/**
 * Detached panels and displays (brief §34), main-window side. A panel is a
 * read-only view (the activity timeline, Guardian's live activity) shown in
 * its own window so it can sit on another monitor; src-tauri/src/panels.rs
 * opens it, remembers where it was and limits what it may call. Desktop only.
 */
import { create } from 'zustand';
import { bridge } from '../bridge';

export type PanelKind = 'timeline' | 'security';
export const PANELS: readonly PanelKind[] = ['timeline', 'security'];
export const PANEL_NAME: Record<PanelKind, string> = {
  timeline: 'Activity Timeline',
  security: 'Security activity',
};
export const panel_label = (p: PanelKind) => `panel-${p}`;

export interface DisplayInfo {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  primary: boolean;
}
interface WindowInfo {
  label: string;
  title: string;
  /** Index into `displays`, or null when the window is on none of them. */
  display: number | null;
}
export interface Displays {
  displays: DisplayInfo[];
  windows: WindowInfo[];
}

export const canDetach = bridge.kind === 'tauri';

async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const api = await import('@tauri-apps/api/core');
  return api.invoke<T>(command, args);
}

const error_text = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface PanelsState {
  open: PanelKind[];
  error: string | null;
  /** Open in its own window (or bring it forward); `focus` false leaves focus where it is. */
  detach(panel: PanelKind, repoId: string, focus?: boolean): void;
  attach(panel: PanelKind): void;
}

export const usePanels = create<PanelsState>((set) => ({
  open: [],
  error: null,
  detach: (panel, repoId, focus = true) => {
    if (!canDetach) return;
    invoke('panel_open', { panel, repoId, focus })
      .then(() => set({ error: null }))
      .catch((e: unknown) => set({ error: `${PANEL_NAME[panel]} could not open in its own window: ${error_text(e)}` }));
  },
  attach: (panel) => {
    if (canDetach) void invoke('panel_close', { panel }).catch(() => {});
  },
}));

/** Display names for a picker: "1 · HDMI-1 · 1920×1080 · primary". */
export function display_label(d: DisplayInfo, i: number): string {
  const scale = d.scale !== 1 ? ` at ${Math.round(d.scale * 100)}%` : '';
  return `${i + 1} · ${d.name} · ${d.width}×${d.height}${scale}${d.primary ? ' · primary' : ''}`;
}

/** The display after `current`, wrapping; the first when the window is on none. */
export function next_display(current: number | null, count: number): number | null {
  if (count < 2) return null;
  return current === null ? 0 : (current + 1) % count;
}

export async function displays_now(): Promise<Displays | null> {
  return canDetach ? invoke<Displays>('displays_now') : null;
}

export async function move_to_display(target: string, index: number): Promise<void> {
  if (canDetach) await invoke('window_to_display', { target, index });
}

/** Move the main window to the next display (palette command). */
export async function main_to_next_display(): Promise<string | null> {
  const d = await displays_now();
  if (!d) return 'Displays are listed only in the desktop app.';
  const here = d.windows.find((w) => w.label === 'main')?.display ?? null;
  const next = next_display(here, d.displays.length);
  if (next === null) return 'Only one display is connected.';
  await move_to_display('main', next);
  return null;
}

/**
 * Follow panels opening and closing; bind open panels to `repoId` (they
 * follow the main window's repository) and reopen those that were open when
 * Spectra last closed; pass the timeline panel's "show this file" requests to
 * `reveal`. Call whenever the open repository changes; returns a cleanup.
 */
export function connect_panels(repoId: string, reveal: (repoId: string, path: string) => void): () => void {
  if (!canDetach) return () => {};
  let live = true;
  const offs: (() => void)[] = [];
  void invoke<{ open: PanelKind[]; remembered: PanelKind[] }>('panel_state').then((s) => {
    if (!live) return;
    usePanels.setState({ open: s.open });
    const again = new Set([...s.open, ...s.remembered]);
    for (const p of again) usePanels.getState().detach(p, repoId, false);
  });
  void import('@tauri-apps/api/event').then(async ({ listen }) => {
    const a = await listen<PanelKind[]>('panels-changed', (e) => usePanels.setState({ open: e.payload }));
    const b = await listen<{ repoId: string; path: string }>('panel-reveal', (e) =>
      reveal(e.payload.repoId, e.payload.path),
    );
    offs.push(a, b);
    if (!live) offs.forEach((off) => off());
  });
  return () => {
    live = false;
    offs.forEach((off) => off());
  };
}
