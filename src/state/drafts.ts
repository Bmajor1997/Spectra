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
const changed = () => {
  version++;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
/** Changes whenever any file gains or loses unsaved edits. */
export const draftsVersion = () => version;
/** Re-render when any file gains or loses unsaved edits. */
export const useDraftsVersion = () => useSyncExternalStore(subscribe, draftsVersion);

export const draftKey = (repoId: string, path: string) => `${repoId}\u0000${path}`;

export function getDraft(key: string): Draft | undefined {
  return drafts.get(key);
}

/** Remember edits; text equal to the base clears the draft. */
export function keepDraft(key: string, base: SourceFile, text: string) {
  const had = drafts.has(key);
  if (text === base.text) drafts.delete(key);
  else drafts.set(key, { base, text });
  if (had !== drafts.has(key)) changed();
}

export function clearDraft(key: string) {
  if (drafts.delete(key)) changed();
}

/** How many files, in any repository, have unsaved edits. */
export const draftCount = () => drafts.size;

/** Call `onChange` whenever a file gains or loses unsaved edits; returns an unsubscribe function. */
export const watchDrafts = (onChange: () => void) => subscribe(onChange);

export const hasDrafts = (repoId: string) =>
  [...drafts.keys()].some(key => key.startsWith(repoId + '\u0000'));

/** Unsaved edits in any repository or worktree other than `repoId`. */
export const hasOtherDrafts = (repoId: string) =>
  [...drafts.keys()].some(key => !key.startsWith(repoId + '\u0000'));
