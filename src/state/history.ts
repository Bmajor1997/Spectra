import { create } from "zustand";
import { before_close } from "./closing";
import { bridge, type HistoryRecord } from "../bridge";
import type { Conversation, Entry } from "../agents/conversation";

/**
 * Conversation history kept on this device (desktop only).
 *
 * What was saved before this launch is loaded once per repository and shown
 * read-only above the live transcript. It is kept apart from `Conversation`
 * on purpose: saved lines cannot be forwarded through Relay, cannot resume a
 * provider session and are never sent to an agent. While saving is on, each
 * conversation is written as its saved lines followed by the lines this launch
 * has written so far and its new lines.
 */
export const MAX_SAVED = 600;
const PREF = "spectra.history.v1";

const SPEAKER: Record<HistoryRecord["speaker"], string> = {
  human: "You",
  "claude-code": "Claude Code",
  codex: "Codex",
};
/** Who a line is from. A prompt that Relay or an assignment sent is not from you. */
export const sender = (e: Pick<HistoryRecord, "speaker" | "via">) =>
  e.via ?? SPEAKER[e.speaker];

export function to_records(entries: readonly Entry[]): HistoryRecord[] {
  return entries.map((e) => ({
    at: e.at,
    speaker: e.speaker,
    kind: e.kind,
    text: e.text,
    ...(e.path ? { path: e.path } : {}),
    ...(e.ok !== undefined ? { ok: e.ok } : {}),
    ...(e.runId !== null ? { runId: e.runId } : {}),
    ...(e.via ? { via: e.via } : {}),
  }));
}

/** A stretch of time during which saving was off: lines recorded then are never written. */
export interface OffPeriod {
  from: number;
  /** Null while saving is still off. */
  to: number | null;
}

/** Whether a line recorded at `at` falls in a period with saving off. */
const recorded_while_off = (at: number, off: readonly OffPeriod[]) =>
  off.some((p) => at >= p.from && (p.to === null || at < p.to));

/** This launch's lines already written for one conversation, and the last entry id looked at. */
export interface Written {
  records: HistoryRecord[];
  last: number;
}

/**
 * The lines written so far plus this launch's entries after `written.last` that were not
 * recorded while saving was off, newest kept. Lines already written stay even after the
 * bounded live transcript has dropped them.
 */
export function appended(
  written: Written,
  entries: readonly Entry[],
  off: readonly OffPeriod[] = [],
): Written {
  const fresh = entries.filter(
    (e) => e.id > written.last && !recorded_while_off(e.at, off),
  );
  return {
    records: [...written.records, ...to_records(fresh)].slice(-MAX_SAVED),
    last: entries.at(-1)?.id ?? written.last,
  };
}

export const repo_of = (key: string) => key.slice(0, key.indexOf("/"));

function read_pref(): boolean {
  try {
    return localStorage.getItem(PREF) !== "off";
  } catch {
    return true;
  }
}

interface HistoryState {
  /** Saving new lines is on (the default; the user can turn it off). */
  enabled: boolean;
  /** Lines saved before this launch, per repository and conversation. */
  saved: Map<string, Map<string, HistoryRecord[]>>;
  /** Per conversation: what this launch has written so far (reset when history is deleted). */
  written: Map<string, Written>;
  /** Periods of this launch with saving off (recorded when the preference changes). */
  off: OffPeriod[];
  error: string | null;
  set_enabled(on: boolean): void;
  load(repoId: string): Promise<void>;
  /** Resolves to whether the conversation is up to date (saved, or deliberately not saved). */
  save(key: string, conversation: Conversation): Promise<boolean>;
  clear(repoId: string, live: Map<string, Conversation>): Promise<void>;
}

const loading = new Map<string, Promise<void>>();
/** Repositories whose history is being deleted: no save may start meanwhile. */
const clearing = new Set<string>();
/** Saves in progress, so a delete can wait for them to finish first. */
const inflight = new Set<Promise<unknown>>();
/** Bumped by each delete: a load or save that started before it must not write old lines back. */
const generation = new Map<string, number>();
const generation_of = (repoId: string) => generation.get(repoId) ?? 0;
/** Per conversation, the save in progress: the next one waits for it, so writes land in order. */
const chains = new Map<string, Promise<unknown>>();
/** Called when a delete finishes or is cancelled, or saving is turned back on, so saves held back are tried again. */
const retryHeld = new Set<() => void>();

const initiallyOn = read_pref();
/** What the Overview says when this launch has no conversation yet. */
export function no_conversations_note(saving: boolean): string {
  return saving
    ? "No conversations in this session yet. Conversations are saved on this device; earlier ones are in Communication under History."
    : "No conversations in this session yet. Saving is off, so conversations are kept only until Spectra closes; turn it on in Communication under History.";
}

export const useHistory = create<HistoryState>((set, get) => ({
  enabled: initiallyOn,
  saved: new Map(),
  written: new Map(),
  // Off at launch: nothing from this launch is saved until it is turned on.
  off: initiallyOn ? [] : [{ from: 0, to: null }],
  error: null,
  set_enabled(enabled) {
    try {
      localStorage.setItem(PREF, enabled ? "on" : "off");
    } catch {
      /* the choice still applies to this launch */
    }
    if (enabled === get().enabled) return;
    const now = Date.now();
    const off = enabled
      ? get().off.map((p) => (p.to === null ? { ...p, to: now } : p))
      : [...get().off, { from: now, to: null }];
    set({ enabled, off });
    // Lines recorded before it was turned off and not yet written are saved now.
    if (enabled) for (const retry of retryHeld) retry();
  },
  load(repoId) {
    if (!bridge.canSaveHistory) return Promise.resolve();
    let pending = loading.get(repoId);
    if (!pending) {
      const started = generation_of(repoId);
      pending = bridge
        .load_history(repoId)
        .then((stored) => {
          // Deleted while this was loading: the result is stale (the next load reads again).
          if (generation_of(repoId) !== started) return;
          const saved = new Map(get().saved);
          saved.set(repoId, new Map(Object.entries(stored)));
          set({ saved });
        })
        .catch((e) => {
          // Without the earlier lines, saving would overwrite them: stay read-only for this repository.
          loading.delete(repoId);
          set({
            error: `Saved history unavailable: ${String((e as Error).message ?? e)}`,
          });
          throw e;
        });
      loading.set(repoId, pending);
    }
    return pending;
  },
  save(key, conversation) {
    // One write per conversation at a time: each takes the newest snapshot when it starts.
    const run = (chains.get(key) ?? Promise.resolve()).then(() =>
      save_now(key, conversation),
    );
    chains.set(
      key,
      run.catch(() => false),
    );
    return run;
  },
  async clear(repoId, live) {
    clearing.add(repoId);
    try {
      // A save already sent would otherwise land after the delete and bring the lines back.
      await Promise.allSettled([...inflight]);
      // Rejects when the user cancels the confirmation: the loaded lines are then still right.
      await bridge.clear_history(repoId);
      // Deleted: a load or save that started before this must not write old lines back.
      generation.set(repoId, generation_of(repoId) + 1);
      loading.delete(repoId);
    } finally {
      clearing.delete(repoId);
      // Saves that arrived while the confirmation was open are tried again, deleted or not.
      for (const retry of retryHeld) retry();
    }
    const saved = new Map(get().saved);
    saved.set(repoId, new Map());
    // This launch's lines so far were deleted too; keep saving only what comes next.
    const written = new Map(get().written);
    for (const key of written.keys())
      if (repo_of(key) === repoId)
        written.set(key, { records: [], last: written.get(key)!.last });
    for (const [key, c] of live)
      if (repo_of(key) === repoId)
        written.set(key, { records: [], last: c.entries.at(-1)?.id ?? 0 });
    set({ saved, written, error: null });
  },
}));

/** Write one conversation now (called one at a time per conversation). */
async function save_now(
  key: string,
  conversation: Conversation,
): Promise<boolean> {
  if (!bridge.canSaveHistory) return true;
  const get = useHistory.getState;
  const set = useHistory.setState;
  const repoId = repo_of(key);
  // Saving is off: nothing is written now. Lines recorded meanwhile stay excluded by `off`;
  // lines from before it was turned off stay owed, and are written once it is back on.
  if (!get().enabled) {
    const last = get().written.get(key)?.last ?? 0;
    return !conversation.entries.some(
      (e) => e.id > last && !recorded_while_off(e.at, get().off),
    );
  }
  if (clearing.has(repoId)) return false; // Retried once the delete has finished.
  const started = generation_of(repoId);
  try {
    await get().load(repoId);
  } catch {
    return false; // reported by load
  }
  // A delete started or finished while this waited: retried with the new state.
  if (clearing.has(repoId) || generation_of(repoId) !== started || !get().enabled)
    return false;
  const saved = get().saved.get(repoId)?.get(key) ?? [];
  const next = appended(
    get().written.get(key) ?? { records: [], last: 0 },
    conversation.entries,
    get().off,
  );
  const records = [...saved, ...next.records].slice(-MAX_SAVED);
  if (!records.length) return true;
  const write = bridge.save_history(repoId, key, records);
  inflight.add(write);
  try {
    await write;
    if (generation_of(repoId) === started)
      set({ written: new Map(get().written).set(key, next) });
    if (get().error) set({ error: null });
    return true;
  } catch (e) {
    set({
      error: `Could not save history: ${String((e as Error).message ?? e)}`,
    });
    return false;
  } finally {
    inflight.delete(write);
  }
}

/**
 * Save conversations shortly after they change; only conversations with
 * new entries are written.
 */
export function connect_history(
  subscribe: (listener: () => void) => () => void,
  conversations: () => Map<string, Conversation>,
) {
  const written = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    const saves: Promise<unknown>[] = [];
    for (const [key, c] of conversations()) {
      const last = c.entries.at(-1)?.id ?? 0;
      if (!last || written.get(key) === last) continue;
      // Marked written only once the save succeeded; otherwise the next change retries it.
      saves.push(
        useHistory
          .getState()
          .save(key, c)
          .then((ok) => ok && written.set(key, last)),
      );
    }
    return Promise.allSettled(saves);
  };
  const schedule = () => {
    if (!timer) timer = setTimeout(() => void flush(), 1000);
  };
  const stop = subscribe(schedule);
  retryHeld.add(schedule);
  // Closing the window does not unmount the page, so lines still waiting for
  // the timer are saved (and saves in flight finished) before it closes.
  const unclose = before_close(async () => {
    if (timer) clearTimeout(timer);
    await flush();
    await Promise.allSettled([...inflight]);
  });
  return () => {
    stop();
    unclose();
    retryHeld.delete(schedule);
    if (timer) clearTimeout(timer);
    void flush();
  };
}
