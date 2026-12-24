import { create } from 'zustand';
import { useSpectra } from './store';

/** The longest excerpt the no-execution review takes (native `controlled_review`). */
export const MAX_EXCERPT = 768;

/**
 * The two ways to ask that keep an agent away from the repository, once chosen elsewhere: which file's isolated
 * task to open (SourcePanel) and what to put in the cloud review's box (Relay). Each is taken once. Neither
 * sends anything: Guardian's own window asks for that.
 */
export const useAsks = create<{ task: string | null; excerpt: string | null }>(() => ({ task: null, excerpt: null }));

/** Whether a file is open, or being opened, as the current one or beside it. */
const onScreen = (path: string, s = useSpectra.getState()) =>
  s.source?.path === path || s.beside.some((b) => b.path === path);

/** Ask for a file's isolated task, once that file is being opened. */
export function askTask(path: string) {
  if (onScreen(path)) useAsks.setState({ task: path });
}
// A request that was not taken ends with its file: it must not come up when that is opened again to be read.
useSpectra.subscribe((s) => {
  const { task } = useAsks.getState();
  if (task !== null && !onScreen(task, s)) useAsks.setState({ task: null });
});

/** The isolated task takes one Python file. */
export const canIsolate = (path: string | null | undefined): path is string => !!path?.endsWith('.py');

/** What of a selection the review can take: all of it, or nothing. Part of one would be read as the whole. */
export const excerptOf = (text: string) =>
  text.length <= MAX_EXCERPT && /^[\n\r\t\x20-\x7e]*$/.test(text) ? text : '';
