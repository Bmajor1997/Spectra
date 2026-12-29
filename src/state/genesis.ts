import { create } from 'zustand';
import { bridge, type GenesisBatch, type GenesisOverview, type GenesisRecord } from '../bridge';
import { useSpectra } from './store';
import { useWatch } from './watch';

/**
 * Editor Genesis (master brief §12): files and folders as they are created,
 * changed, renamed and deleted. The desktop core walks the repository and
 * sends what changed; this store keeps it per repository, holds the view
 * while paused, and names who Spectra saw writing each file.
 */

/** Changes kept per repository in the view (the core keeps up to 5,000). */
const MAX_RECORDS = 5000;
/** How long before a change an agent's report of writing that file counts as its author. */
export const ATTRIBUTION_MS = 30_000;
/** A write reported this long after the walk saw the change still counts (the walk can run first). */
const LATE_MS = 3_000;

export interface Touch {
  path: string;
  who: string;
  at: number;
}

/** Who wrote a change, from the file writes Spectra saw reported: the latest report before it. */
export function likely_author(r: GenesisRecord, touches: readonly Touch[]): string | null {
  const paths = new Set([r.path, ...(r.from ? [r.from] : [])]);
  let best: Touch | null = null;
  for (const t of touches) {
    const matches = paths.has(t.path) || (r.dir && t.path.startsWith(r.path + '/'));
    if (!matches || t.at < r.at - ATTRIBUTION_MS || t.at > r.at + LATE_MS) continue;
    if (!best || t.at > best.at) best = t;
  }
  return best?.who ?? null;
}

/** Whether a batch changes the repository's structure (so Live Explorer should rescan). */
export const changes_structure = (records: readonly GenesisRecord[]) => records.some((r) => r.kind !== 'modified');

/**
 * Whether Editor Genesis should rescan the explorer for these changes. When the
 * operating system watches the open repository, its watcher already rescans.
 */
export const needs_rescan = (records: readonly GenesisRecord[], watch: 'off' | 'on' | 'failed') =>
  changes_structure(records) && watch !== 'on';

interface RepoGenesis {
  records: GenesisRecord[];
  overview: Omit<GenesisOverview, 'records'> | null;
  /** While paused, the seq the view stopped at; later records wait. */
  pausedAt: number | null;
}

interface GenesisState {
  repos: Record<string, RepoGenesis>;
  touches: Record<string, Touch[]>;
  /** The record whose text is shown. */
  selected: number | null;
  /** Bumped on each batch, for views that follow the latest change. */
  version: number;
  error: string | null;
  watch(repoId: string): Promise<void>;
  receive(b: GenesisBatch): void;
  pause(repoId: string): void;
  live(repoId: string): void;
  select(seq: number | null): void;
  /** Delete the saved history after a native confirmation; resolves to why it was not deleted, or null. */
  clear(repoId: string): Promise<string | null>;
  /** The history was cleared: drop this repository's records. */
  cleared(repoId: string): void;
  /** Record that Spectra saw `who` write `path` (agent reports, saves in Spectra). */
  touched(repoId: string, path: string, who: string): void;
}

const empty_record = (): RepoGenesis => ({ records: [], overview: null, pausedAt: null });

/** Snapshots and live events can contain the same native change. */
function merge_records(current: GenesisRecord[], incoming: GenesisRecord[]) {
  const records = new Map(current.map((record) => [record.seq, record]));
  for (const record of incoming) records.set(record.seq, record);
  return [...records.values()].sort((a, b) => a.seq - b.seq).slice(-MAX_RECORDS);
}

export const useGenesis = create<GenesisState>((set, get) => ({
  repos: {},
  touches: {},
  selected: null,
  version: 0,
  error: null,
  async watch(repoId) {
    try {
      const o = await bridge.genesis_watch(repoId);
      if (!o) {
        set({ error: 'Editor Genesis needs the Spectra desktop app.' });
        return;
      }
      const { records, ...overview } = o;
      set((s) => {
        const cur = s.repos[repoId] ?? empty_record();
        // Keep anything that arrived as an event while the call was in flight.
        return {
          error: null,
          repos: { ...s.repos, [repoId]: { ...cur, records: merge_records(cur.records, records), overview } },
        };
      });
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    }
  },
  receive(b) {
    set((s) => {
      const cur = s.repos[b.repoId] ?? empty_record();
      return {
        version: s.version + 1,
        repos: {
          ...s.repos,
          [b.repoId]: {
            ...cur,
            records: merge_records(cur.records, b.records),
            overview: cur.overview && { ...cur.overview, watched: b.watched, truncated: b.truncated, error: null },
          },
        },
      };
    });
  },
  pause(repoId) {
    set((s) => {
      const cur = s.repos[repoId] ?? empty_record();
      return { repos: { ...s.repos, [repoId]: { ...cur, pausedAt: cur.records.at(-1)?.seq ?? 0 } } };
    });
  },
  live(repoId) {
    set((s) => {
      const cur = s.repos[repoId] ?? empty_record();
      return { selected: null, repos: { ...s.repos, [repoId]: { ...cur, pausedAt: null } } };
    });
  },
  select: (seq) => set({ selected: seq }),
  async clear(repoId) {
    try {
      await bridge.genesis_clear(repoId);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      return m === 'Cancelled' ? null : `Not cleared: ${m}`;
    }
    get().cleared(repoId);
    return null;
  },
  cleared(repoId) {
    set((s) => {
      const cur = s.repos[repoId] ?? empty_record();
      return {
        selected: null,
        repos: {
          ...s.repos,
          [repoId]: {
            ...cur,
            records: [],
            pausedAt: null,
            overview: cur.overview && { ...cur.overview, restoredThrough: 0, savedError: null },
          },
        },
      };
    });
  },
  touched(repoId, path, who) {
    const now = Date.now();
    set((s) => {
      // Reports older than the attribution window can no longer name anyone.
      const kept = (s.touches[repoId] ?? []).filter((t) => t.at > now - 4 * ATTRIBUTION_MS);
      return { touches: { ...s.touches, [repoId]: [...kept.slice(-500), { path, who, at: now }] } };
    });
  },
}));

/** The records a view shows: all of them while live, those up to the pause point while paused. */
export function visible_records(g: RepoGenesis | undefined): { records: GenesisRecord[]; waiting: number } {
  if (!g) return { records: [], waiting: 0 };
  if (g.pausedAt === null) return { records: g.records, waiting: 0 };
  const records = g.records.filter((r) => r.seq <= g.pausedAt!);
  return { records, waiting: g.records.length - records.length };
}

let rescan: ReturnType<typeof setTimeout> | undefined;

/** Connect Genesis events (call once): records, and a rescan so Live Explorer shows new and removed files. */
export function connect_genesis(): () => void {
  const off = bridge.on_genesis((b) => {
    useGenesis.getState().receive(b);
    const spectra = useSpectra.getState();
    if (needs_rescan(b.records, useWatch.getState().state) && spectra.repoId === b.repoId) {
      clearTimeout(rescan);
      rescan = setTimeout(() => {
        const now = useSpectra.getState();
        if (now.repoId !== b.repoId || now.loading) return;
        void now.open_repository(
          bridge.rescan(b.repoId).then((scene) => ({ repoId: b.repoId, scene })),
          true,
        );
      }, 1200);
    }
    if (spectra.repoId === b.repoId && spectra.model)
      for (const r of b.records) if (!r.dir && r.kind !== 'deleted') spectra.record_activity(r.path, 'touch');
  });
  return () => {
    clearTimeout(rescan);
    off();
  };
}
