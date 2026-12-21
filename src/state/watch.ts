import { create } from 'zustand';
import { bridge, type RepositoryChanged } from '../bridge';
import { useSpectra } from './store';
import { recordGenesis } from './genesisCapture';

/**
 * Live filesystem changes (desktop only). The native watcher reports bursts
 * of changed paths; each burst triggers one rescan of the open repository,
 * which keeps existing stars in place. Changed stars get a neutral "system"
 * touch: the watcher cannot tell who changed a file, so it never claims an
 * agent or a person did.
 */
type WatchState = 'off' | 'on' | 'failed';
export const useWatch = create<{ state: WatchState }>(() => ({ state: 'off' }));

/** Minimum time between the end of one rescan and the start of the next. */
const GAP_MS = 1000;

/**
 * Runs `refresh` for change bursts one at a time. Bursts that arrive while a
 * refresh runs are merged into a single follow-up refresh. A failed refresh
 * is retried up to three times.
 */
export class Coalescer {
  private running = false;
  private pending: { paths: Set<string> } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  constructor(
    private readonly refresh: (paths: string[]) => Promise<void>,
    private readonly gap = GAP_MS,
  ) {}

  push(paths: string[]) {
    this.pending ??= { paths: new Set() };
    for (const p of paths) this.pending.paths.add(p);
    if (!this.running && !this.timer) void this.run();
  }

  private async run() {
    const next = this.pending;
    if (!next) return;
    this.pending = null;
    this.running = true;
    try {
      await this.refresh([...next.paths]);
      this.failures = 0;
    } catch {
      // Retry a few times (for example while another repository is loading); a new burst retries again.
      if (++this.failures <= 3) {
        this.pending ??= { paths: new Set() };
        for (const p of next.paths) this.pending.paths.add(p);
      }
    } finally {
      this.running = false;
      if (this.pending)
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.run();
        }, this.gap);
    }
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }
}

async function rescan(repoId: string, paths: string[]) {
  const state = useSpectra.getState();
  if (state.repoId !== repoId) return;
  if (state.loading) throw Error('busy'); // retried with the next burst
  const before = state.model;
  await state.openRepository(
    bridge.rescan(repoId).then((scene) => ({ repoId, scene })),
    true,
  );
  const after = useSpectra.getState();
  if (after.repoId !== repoId) return;
  for (const p of paths) if (after.model?.byPath.has(p)) after.recordActivity(p, 'touch', 'system');
  void recordGenesis(repoId, before, after.model, paths).catch(() => {});
}

/** Watch the open repository and rescan it when files change. Call once. */
export function connectWatcher(): () => void {
  if (!bridge.canWatch) return () => {};
  let coalescer: Coalescer | null = null;
  let watched: string | null = null;
  const follow = (repoId: string | null) => {
    if (repoId === watched) return;
    watched = repoId;
    coalescer?.stop();
    coalescer = repoId ? new Coalescer((paths) => rescan(repoId, paths)) : null;
    bridge
      .watchRepository(repoId)
      .then((ok) => {
        if (watched === repoId) useWatch.setState({ state: !repoId ? 'off' : ok ? 'on' : 'failed' });
      })
      .catch(() => {
        if (watched === repoId) useWatch.setState({ state: 'failed' });
      });
  };
  follow(useSpectra.getState().repoId);
  const unsubscribe = useSpectra.subscribe((s) => follow(s.repoId));
  const unlisten = bridge.onRepositoryChanged((e: RepositoryChanged) => {
    if (e.repoId === watched && (e.paths.length || e.more || e.git)) coalescer?.push(e.paths);
  });
  return () => {
    unsubscribe();
    unlisten();
    coalescer?.stop();
    void bridge.watchRepository(null).catch(() => {});
  };
}
