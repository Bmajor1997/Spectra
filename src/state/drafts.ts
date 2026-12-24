import { useSyncExternalStore } from 'react';
import type { SourceFile } from '../bridge';

/**
 * Unsaved edits, kept outside the editor components so that remounting an
 * editor (keeping a file beside another, opening another file and coming
 * back, switching operating modes) never loses them. Cleared on save,
 * discard or an explicit close. In memory only: nothing is written to disk.
 */
interface Draft {
  /** The on-disk version the edits are based on. */
  base: SourceFile;
  text: string;
}

const drafts = new Map<string, Draft>();

// Which files have unsaved edits, observable for views such as the tab strip.
// Bumped only when a file gains or loses its draft, not on every keystroke.
let version = 0;
const listeners = new Set<() => void>();
const notify_listeners = () => {
  version++;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
/** Changes whenever any file gains or loses unsaved edits. */
export const drafts_version = () => version;
/** Re-render when any file gains or loses unsaved edits. */
export const useDraftsVersion = () => useSyncExternalStore(subscribe, drafts_version);

export const draft_key = (repoId: string, path: string) => `${repoId}\u0000${path}`;

export function get_draft(key: string): Draft | undefined {
  return drafts.get(key);
}

/** Remember edits; text equal to the base clears the draft. */
export function keep_draft(key: string, base: SourceFile, text: string) {
  const had = drafts.has(key);
  if (text === base.text) drafts.delete(key);
  else drafts.set(key, { base, text });
  if (had !== drafts.has(key)) notify_listeners();
}

export function clear_draft(key: string) {
  if (drafts.delete(key)) notify_listeners();
}

/** How many files, in any repository, have unsaved edits. */
export const draft_count = () => drafts.size;

/** Call `on_change` whenever a file gains or loses unsaved edits; returns an unsubscribe function. */
export const watch_drafts = (on_change: () => void) => subscribe(on_change);

export const has_drafts = (repoId: string) =>
  [...drafts.keys()].some(key => key.startsWith(repoId + '\u0000'));

/** Unsaved edits in any repository or worktree other than `repoId`. */
export const has_other_drafts = (repoId: string) =>
  [...drafts.keys()].some(key => !key.startsWith(repoId + '\u0000'));
