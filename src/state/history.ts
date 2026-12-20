import { create } from 'zustand';
import { bridge, type HistoryRecord } from '../bridge';
import type { Conversation, Entry } from '../agents/conversation';

/**
 * Conversation history kept on this device (desktop only).
 *
 * What was saved before this launch is loaded once per repository and shown
 * read-only above the live transcript. It is kept apart from `Conversation`
 * on purpose: saved lines cannot be forwarded through Relay, cannot resume a
 * provider session and are never sent to an agent. While saving is on, each
 * conversation is written as its saved lines followed by this launch's lines.
 */
export const MAX_SAVED = 600;
const PREF = 'spectra.history.v1';

export function toRecords(entries: readonly Entry[]): HistoryRecord[] {
  return entries.map((e) => ({
    at: e.at,
    speaker: e.speaker,
    kind: e.kind,
    text: e.text,
    ...(e.path ? { path: e.path } : {}),
    ...(e.ok !== undefined ? { ok: e.ok } : {}),
    ...(e.runId !== null ? { runId: e.runId } : {}),
  }));
}

/** Saved lines, then this launch's lines after `since` (an entry id), newest kept. */
export function merged(saved: readonly HistoryRecord[], entries: readonly Entry[], since = 0): HistoryRecord[] {
  return [...saved, ...toRecords(entries.filter((e) => e.id > since))].slice(-MAX_SAVED);
}

export const repoOf = (key: string) => key.slice(0, key.indexOf('/'));

function readPref(): boolean {
  try {
    return localStorage.getItem(PREF) !== 'off';
  } catch {
    return true;
  }
}

interface HistoryState {
  /** Saving new lines is on (the default; the user can turn it off). */
  enabled: boolean;
  /** Lines saved before this launch, per repository and conversation. */
  saved: Map<string, Map<string, HistoryRecord[]>>;
  /** Per conversation: only entries after this id are saved (set when history is cleared). */
  since: Map<string, number>;
  error: string | null;
  setEnabled(on: boolean): void;
  load(repoId: string): Promise<void>;
  save(key: string, conversation: Conversation): Promise<void>;
  clear(repoId: string, live: Map<string, Conversation>): Promise<void>;
}

const loading = new Map<string, Promise<void>>();

export const useHistory = create<HistoryState>((set, get) => ({
  enabled: readPref(),
  saved: new Map(),
  since: new Map(),
  error: null,
  setEnabled(enabled) {
    try {
      localStorage.setItem(PREF, enabled ? 'on' : 'off');
    } catch {
      /* the choice still applies to this launch */
    }
    set({ enabled });
  },
  load(repoId) {
    if (!bridge.canSaveHistory) return Promise.resolve();
    let pending = loading.get(repoId);
    if (!pending) {
      pending = bridge
        .loadHistory(repoId)
        .then((stored) => {
          const saved = new Map(get().saved);
          saved.set(repoId, new Map(Object.entries(stored)));
          set({ saved });
        })
        .catch((e) => {
          // Without the earlier lines, saving would overwrite them: stay read-only for this repository.
          loading.delete(repoId);
          set({ error: `Saved history unavailable: ${String((e as Error).message ?? e)}` });
          throw e;
        });
      loading.set(repoId, pending);
    }
    return pending;
  },
  async save(key, conversation) {
    if (!bridge.canSaveHistory || !get().enabled) return;
    const repoId = repoOf(key);
    try {
      await get().load(repoId);
    } catch {
      return; // reported by load
    }
    const saved = get().saved.get(repoId)?.get(key) ?? [];
    const records = merged(saved, conversation.entries, get().since.get(key));
    if (!records.length) return;
    try {
      await bridge.saveHistory(repoId, key, records);
      if (get().error) set({ error: null });
    } catch (e) {
      set({ error: `Could not save history: ${String((e as Error).message ?? e)}` });
    }
  },
  async clear(repoId, live) {
    await bridge.clearHistory(repoId);
    const saved = new Map(get().saved);
    saved.set(repoId, new Map());
    // This launch's lines so far were cleared too; keep saving only what comes next.
    const since = new Map(get().since);
    for (const [key, c] of live) if (repoOf(key) === repoId) since.set(key, c.entries.at(-1)?.id ?? 0);
    set({ saved, since, error: null });
  },
}));

/**
 * Save conversations shortly after they change; only conversations with
 * new entries are written.
 */
export function connectHistory(subscribe: (listener: () => void) => () => void, conversations: () => Map<string, Conversation>) {
  const written = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    for (const [key, c] of conversations()) {
      const last = c.entries.at(-1)?.id ?? 0;
      if (!last || written.get(key) === last) continue;
      written.set(key, last);
      void useHistory.getState().save(key, c);
    }
  };
  const stop = subscribe(() => {
    if (!timer) timer = setTimeout(flush, 1000);
  });
  return () => {
    stop();
    if (timer) clearTimeout(timer);
    flush();
  };
}
