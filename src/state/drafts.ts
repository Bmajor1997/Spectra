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

export const draftKey = (repoId: string, path: string) => `${repoId}\u0000${path}`;

export function getDraft(key: string): Draft | undefined {
  return drafts.get(key);
}

/** Remember edits; text equal to the base clears the draft. */
export function keepDraft(key: string, base: SourceFile, text: string) {
  if (text === base.text) drafts.delete(key);
  else drafts.set(key, { base, text });
}

export function clearDraft(key: string) {
  drafts.delete(key);
}

export const hasDrafts = (repoId: string) =>
  [...drafts.keys()].some(key => key.startsWith(repoId + '\u0000'));

/** Unsaved edits in any repository or worktree other than `repoId`. */
export const hasOtherDrafts = (repoId: string) =>
  [...drafts.keys()].some(key => !key.startsWith(repoId + '\u0000'));
