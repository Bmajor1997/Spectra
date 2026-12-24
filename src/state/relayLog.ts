import { create } from 'zustand';
import { bridge, type RelayLogEntry } from '../bridge';
import { before_close } from './closing';
import { relay, type Assignment } from '../agents/relay';

/**
 * Saved Relay decisions (desktop only). Only the decision record is kept: who
 * asked whom, purpose, objective, outcome and times. The quoted response and
 * the generated prompt stay in memory, so saved entries can never be
 * dispatched again.
 */
export function to_entry(a: Assignment): RelayLogEntry | null {
  if (a.status === 'pending') return null;
  return {
    id: a.id,
    at: a.at,
    decided: a.decided,
    from: a.from,
    slot: a.slot,
    target: a.target,
    destination: a.destination,
    purpose: a.purpose,
    reason: a.reason,
    status: a.status,
    failure: a.failure,
  };
}

const signature = (e: RelayLogEntry) => `${e.status}|${e.failure ?? ''}|${e.decided ?? ''}`;

/** Decided records whose saved form changed since the last call, grouped by repository. */
export function changed_entries(records: readonly Assignment[], sent: Map<string, string>) {
  const byRepo = new Map<string, RelayLogEntry[]>();
  for (const record of records) {
    const entry = to_entry(record);
    if (!entry || sent.get(entry.id) === signature(entry)) continue;
    sent.set(entry.id, signature(entry));
    byRepo.set(record.repo, [...(byRepo.get(record.repo) ?? []), entry]);
  }
  return byRepo;
}

interface RelayLogState {
  repoId: string | null;
  /** Saved decisions of the open repository, newest first. */
  saved: RelayLogEntry[];
  error: string | null;
  /** The saved file exists but could not be read: deleting it is the way back to saving. */
  unreadable: boolean;
  /** This launch saved decisions for the open repository (so there is something to delete). */
  written: boolean;
  load(repoId: string | null): Promise<void>;
  clear(): Promise<void>;
}

export const useRelayLog = create<RelayLogState>((set, get) => ({
  repoId: null,
  saved: [],
  error: null,
  unreadable: false,
  written: false,
  async load(repoId) {
    set({ repoId, saved: [], error: null, unreadable: false, written: false });
    if (!repoId || !bridge.canSaveRelayLog) return;
    try {
      const saved = await bridge.load_relay_log(repoId);
      if (get().repoId === repoId) set({ saved });
    } catch (error) {
      if (get().repoId === repoId) set({ error: `Saved Relay history unavailable: ${String(error)}`, unreadable: true });
    }
  },
  async clear() {
    const { repoId } = get();
    if (!repoId) return;
    try {
      // After every save, including decisions still waiting for the save delay, so none of
      // them can bring entries back once the history is deleted.
      void flush_relay();
      await run_in_order(repoId, () => bridge.clear_relay_log(repoId));
      // Another repository may be open by now: its saved history was not touched.
      if (get().repoId === repoId) set({ saved: [], error: null, unreadable: false, written: false });
    } catch (error) {
      if (String(error).includes('Cancelled') || get().repoId !== repoId) return;
      set({ error: `Could not delete saved Relay history: ${String(error)}` });
    }
  },
}));

const sent = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | null = null;

const queues = new Map<string, Promise<unknown>>();

/**
 * Run `job` after every earlier job for the same repository has settled, so an older snapshot
 * can never be written after a newer one. The returned promise settles with the job.
 */
export function run_in_order<T>(repo: string, job: () => Promise<T>): Promise<T> {
  const run = (queues.get(repo) ?? Promise.resolve()).then(job, job);
  const tail = run.catch(() => {});
  queues.set(repo, tail);
  void tail.then(() => {
    if (queues.get(repo) === tail) queues.delete(repo);
  });
  return run;
}

/** Send every unsaved decision now; settles when the writes (and earlier ones) have finished. */
function flush_relay(): Promise<unknown> {
  if (timer) clearTimeout(timer);
  timer = null;
  const writes: Promise<unknown>[] = [];
  for (const [repo, entries] of changed_entries(relay.records, sent))
    writes.push(run_in_order(repo, () => bridge.record_relay_log(repo, entries)).then(
      () => {
        if (useRelayLog.getState().repoId === repo) useRelayLog.setState({ written: true });
      },
      (error) => {
        for (const e of entries) sent.delete(e.id);
        if (useRelayLog.getState().repoId === repo) useRelayLog.setState({ error: `Relay history not saved: ${String(error)}` });
      },
    ));
  return Promise.all(writes);
}

// A decision made just before the window closes is saved before it closes (the desktop shell
// holds the close until then); one made just before a reload is still sent.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => void flush_relay());
  before_close(flush_relay);
}

/** Save decided Relay requests shortly after they change (no-op outside the desktop app). */
export function persist_relay() {
  if (!bridge.canSaveRelayLog || timer) return;
  timer = setTimeout(() => void flush_relay(), 300);
}
