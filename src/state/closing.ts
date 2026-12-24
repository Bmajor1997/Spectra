import { bridge } from '../bridge';

const savers = new Set<() => Promise<unknown>>();
let attached = false;

/**
 * Run `save` before the main window closes. The close is held until every
 * registered save has settled (the shell closes anyway after a few seconds).
 * Returns a function that removes `save`.
 */
export function before_close(save: () => Promise<unknown>): () => void {
  savers.add(save);
  if (!attached) {
    attached = true;
    bridge.on_closing(() => Promise.allSettled([...savers].map((s) => s())));
  }
  return () => savers.delete(save);
}
