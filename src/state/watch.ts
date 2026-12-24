import { create } from 'zustand';
import { bridge, type RepositoryChanged } from '../bridge';
import { useSpectra } from './store';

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
  /** When the last refresh ended: the next one starts no sooner than `gap` after it. */
  private ended = -Infinity;
  constructor(
    private readonly refresh: (paths: string[]) => Promise<void>,
    private readonly gap = GAP_MS,
  ) {}

  push(paths: string[]) {
    this.failures = 0; // A new burst gets its own retries.
    this.pending ??= { paths: new Set() };
    for (const p of paths) this.pending.paths.add(p);
    if (!this.running && !this.timer) this.later();
  }

  /** Run the pending refresh once the gap since the last one has passed. */
  private later() {
    const wait = this.ended + this.gap - Date.now();
    if (wait <= 0) return void this.run();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, wait);
  }

  private keep(paths: Iterable<string>) {
    this.pending ??= { paths: new Set() };
    for (const p of paths) this.pending.paths.add(p);
  }

  private async run() {
    const next = this.pending;
    if (!next) return;
    this.pending = null;
    this.running = true;
    try {
      await this.refresh([...next.paths]);
      this.failures = 0;
    } catch (e) {
      // Another load in progress (the folder picker, a repository switch) is
      // not a failure: wait for it, however long it takes.
      if (e instanceof Busy) this.keep(next.paths);
      else if (++this.failures <= 3) this.keep(next.paths);
    } finally {
      this.running = false;
      this.ended = Date.now();
      if (this.pending) this.later();
    }
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }
}

/** Thrown while another load runs; the burst waits instead of counting as a failure. */
export class Busy extends Error {}

async function rescan(repoId: string, paths: string[]) {
  const state = useSpectra.getState();
  if (state.repoId !== repoId) return;
  if (state.loading) throw new Busy('busy');
  const before = state.model;
  // A background refresh: an error is retried, never shown as a banner.
  const scene = await bridge.rescan(repoId);
  const now = useSpectra.getState();
  if (now.repoId !== repoId) return;
  // Another load started, or even finished (for example after a Git action), meanwhile: this
  // result may be older than what is shown, so scan again instead of applying it.
  if (now.loading || now.model !== before) throw new Busy('busy');
  now.set_repository({ repoId, scene }, true);
  const after = useSpectra.getState();
  for (const p of paths) if (after.model?.byPath.has(p)) after.record_activity(p, 'touch', 'system');
}

/** Watch the open repository and rescan it when files change. Call once. */
export function connect_watcher(): () => void {
  if (!bridge.canWatch) return () => {};
  let coalescer: Coalescer | null = null;
  let watched: string | null = null;
  let requests: Promise<boolean> = Promise.resolve(true);
  const follow = (repoId: string | null) => {
    if (repoId === watched) return;
    watched = repoId;
    coalescer?.stop();
    coalescer = repoId ? new Coalescer((paths) => rescan(repoId, paths)) : null;
    // Requests go to the desktop shell one after another, so the last one
    // sent is the one in effect (a stop and a start never swap places).
    requests = requests.catch(() => false).then(() => bridge.watch_repository(repoId));
    requests
      .then((ok) => {
        if (watched !== repoId) return;
        useWatch.setState({ state: !repoId ? 'off' : ok ? 'on' : 'failed' });
        // Changes made after the repository was indexed but before watching began are caught up.
        if (repoId && ok) coalescer?.push([]);
      })
      .catch(() => {
        if (watched === repoId) useWatch.setState({ state: 'failed' });
      });
  };
  follow(useSpectra.getState().repoId);
  const unsubscribe = useSpectra.subscribe((s) => follow(s.repoId));
  const unlisten = bridge.on_repository_changed((e: RepositoryChanged) => {
    if (e.stopped) {
      if (e.repoId === watched) useWatch.setState({ state: 'failed' });
      return;
    }
    if (e.repoId === watched && (e.paths.length || e.more || e.git)) coalescer?.push(e.paths);
  });
  return () => {
    unsubscribe();
    unlisten();
    coalescer?.stop();
    void requests.catch(() => false).then(() => bridge.watch_repository(null).catch(() => {}));
  };
}
