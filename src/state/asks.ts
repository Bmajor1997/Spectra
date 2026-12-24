import { create } from 'zustand';
import { useShell } from './shell';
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
const on_screen = (path: string, s = useSpectra.getState()) =>
  s.source?.path === path || s.beside.some((b) => b.path === path);

/** Ask for a file's isolated task, once that file is being opened. */
export function ask_task(path: string) {
  if (on_screen(path)) useAsks.setState({ task: path });
}
// A request that was not taken ends with its file: it must not come up when that is opened again to be read.
useSpectra.subscribe((s, before) => {
  // Code of one repository is never put into another's request.
  if (s.repoId !== before.repoId) useAsks.setState({ excerpt: null });
  const { task } = useAsks.getState();
  if (task !== null && !on_screen(task, s)) useAsks.setState({ task: null });
});
// Guardian's page was left before its form could take it.
useShell.subscribe((s) => {
  if (s.workspace !== 'guardian' && useAsks.getState().excerpt !== null) useAsks.setState({ excerpt: null });
});

/** The isolated task takes one Python file. */
export const can_isolate = (path: string | null | undefined): path is string => !!path?.endsWith('.py');

/** What of a selection the review can take: all of it, or nothing. Part of one would be read as the whole. */
export const excerpt_of = (text: string) =>
  text.length <= MAX_EXCERPT && /^[\n\r\t\x20-\x7e]*$/.test(text) ? text : '';
