import { create } from 'zustand';

/** The longest excerpt the no-execution review takes (native `controlled_review`). */
export const MAX_EXCERPT = 768;

/**
 * The two ways to ask that keep an agent away from the repository, once chosen elsewhere: which file's isolated
 * task to open (SourcePanel) and what to put in the cloud review's box (Relay). Each is taken once. Neither
 * sends anything: Guardian's own window asks for that.
 */
export const useAsks = create<{ task: string | null; excerpt: string | null }>(() => ({ task: null, excerpt: null }));

/** The isolated task takes one Python file. */
export const canIsolate = (path: string | null | undefined): path is string => !!path?.endsWith('.py');

/** What of a selection the review can take: all of it, or nothing. Part of one would be read as the whole. */
export const excerptOf = (text: string) =>
  text.length <= MAX_EXCERPT && /^[\n\r\t\x20-\x7e]*$/.test(text) ? text : '';
