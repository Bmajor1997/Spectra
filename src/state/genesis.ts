import { create } from 'zustand';
import type { AgentKind } from '../bridge';

/**
 * Editor Genesis: a live feed of files and folders appearing, changing and
 * disappearing in the open repository, built from the desktop watcher's
 * rescans. Text versions are captured in memory when a change is observed,
 * so earlier versions can be inspected and compared during this launch.
 *
 * Attribution is only claimed when an agent's own console reported the same
 * path shortly before; otherwise a change is "not attributed" (the watcher
 * cannot tell who wrote a file).
 */
export type ChangeKind = 'created' | 'modified' | 'deleted';
export interface Change {
  id: number;
  at: number;
  repoId: string;
  path: string;
  folder: boolean;
  kind: ChangeKind;
  /** Agent whose console reported this path within ATTRIBUTION_MS, if any. */
  by: { agent: AgentKind; slot: number } | null;
  /** Captured text after the change (null: deleted, folder, binary, too large or unreadable). */
  text: string | null;
  /** Why no text was captured, when it matters. */
  note?: string;
}

export const ATTRIBUTION_MS = 15_000;
const MAX_CHANGES = 300;
const MAX_TEXT = 200_000;
const MAX_TOTAL = 6_000_000;

/** Compare a path's presence and kind before and after a rescan. */
export function classify(before: boolean, after: boolean): ChangeKind | null {
  if (!before && after) return 'created';
  if (before && !after) return 'deleted';
  if (before && after) return 'modified';
  return null;
}

/**
 * The latest earlier version of the same path, to compare against:
 * `{ text }` for captured text, `'deleted'` when it was removed in between,
 * `'missing'` when an earlier version exists but its text was not captured,
 * and undefined when no earlier change was observed during this launch.
 */
export function previousText(changes: readonly Change[], change: Change): { text: string } | 'deleted' | 'missing' | undefined {
  for (let i = changes.indexOf(change) + 1; i < changes.length; i++) {
    const c = changes[i];
    if (c.repoId !== change.repoId || c.path !== change.path) continue;
    if (c.kind === 'deleted') return 'deleted';
    return c.text === null ? 'missing' : { text: c.text };
  }
  return undefined;
}

export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };

/** Line diff (longest common subsequence). Returns null when the inputs are too large to compare here. */
export function diffLines(a: string, b: string, limit = 2000): DiffLine[] | null {
  const x = a.split('\n');
  const y = b.split('\n');
  if (x.length > limit || y.length > limit) return null;
  const n = x.length;
  const m = y.length;
  const w = m + 1;
  const dp = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * w + j] = x[i] === y[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push({ kind: 'same', text: x[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) out.push({ kind: 'del', text: x[i++] });
    else out.push({ kind: 'add', text: y[j++] });
  }
  while (i < n) out.push({ kind: 'del', text: x[i++] });
  while (j < m) out.push({ kind: 'add', text: y[j++] });
  return out;
}

/** Keep the newest changes within the count and captured-text budgets. */
export function trim(changes: Change[]): Change[] {
  let total = 0;
  const out = changes.slice(0, MAX_CHANGES);
  return out.map((c) => {
    total += c.text?.length ?? 0;
    return total > MAX_TOTAL && c.text !== null ? { ...c, text: null, note: 'Text released to save memory' } : c;
  });
}

export const capturable = (size: number, binary: boolean, truncated: boolean) =>
  binary ? 'Binary file' : truncated || size > MAX_TEXT ? 'Too large to capture' : null;

interface GenesisState {
  open: boolean;
  /** Newest change id shown when paused; null while live. New changes are still recorded. */
  pausedAt: number | null;
  /** Newest first. */
  changes: Change[];
  /** Change shown in the detail pane (null: the newest shown). */
  selected: number | null;
  setOpen(open: boolean): void;
  /** Pause live viewing, or return to live (which also follows the newest change again). */
  setPaused(paused: boolean): void;
  select(id: number): void;
  add(changes: Omit<Change, 'id'>[]): void;
  /** Per repository: changed paths in large bursts that the watcher reported without names. */
  unnamed: Record<string, number>;
  unlisted(repoId: string, count: number): void;
  clear(): void;
}

/** Changes visible in the feed: everything while live, up to the pause point while paused. */
export function visible(changes: readonly Change[], pausedAt: number | null) {
  return pausedAt === null ? changes : changes.filter((c) => c.id <= pausedAt);
}

let seq = 0;
export const useGenesis = create<GenesisState>((set, get) => ({
  open: false,
  pausedAt: null,
  changes: [],
  selected: null,
  setOpen: (open) => set({ open }),
  setPaused: (paused) => set(paused ? { pausedAt: get().changes[0]?.id ?? 0 } : { pausedAt: null, selected: null }),
  // Inspecting an earlier change pauses the feed so it does not move underneath.
  select: (selected) => set({ selected, pausedAt: get().pausedAt ?? get().changes[0]?.id ?? 0 }),
  add(added) {
    if (!added.length) return;
    const fresh = added.map((c) => ({ ...c, id: ++seq }));
    set((s) => ({ changes: trim([...fresh.reverse(), ...s.changes]) }));
  },
  unnamed: {},
  unlisted: (repoId, count) => set((s) => ({ unnamed: { ...s.unnamed, [repoId]: (s.unnamed[repoId] ?? 0) + count } })),
  clear: () => set({ changes: [], selected: null, pausedAt: null, unnamed: {} }),
}));
