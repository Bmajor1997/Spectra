import { create } from 'zustand';
import { bridge, type ObservedEvent } from '../bridge';
import { actorOf, AGENT_NAME } from '../agents/conversation';
import { useGenesis } from './genesis';
import { comets } from './agents';
import { useSpectra } from './store';

/**
 * Sessions started outside Spectra (master brief §27), reported by their
 * lifecycle hooks. Observation only: Spectra cannot pause, stop or restrict
 * them, and Guardian does not control them.
 */
interface ObservedState {
  /** Bumped on every event, so views re-read the session list. */
  version: number;
  /** Events received since Spectra started. */
  received: number;
  note(e: ObservedEvent): void;
}

export const useObserved = create<ObservedState>((set) => ({
  version: 0,
  received: 0,
  note: () => set((s) => ({ version: s.version + 1, received: s.received + 1 })),
}));

/** The file an observed event lights, if it is in the repository on screen. */
export function litPath(e: ObservedEvent, repoId: string | null): string | null {
  if (e.kind !== 'fileTouched' || !e.relPath || !repoId || e.repoId !== repoId) return null;
  return e.relPath;
}

function ingestObserved(e: ObservedEvent) {
  useObserved.getState().note(e);
  if (e.kind === 'fileTouched' && e.relPath && e.repoId && e.op && ['create', 'write', 'edit', 'delete'].includes(e.op))
    useGenesis.getState().touched(e.repoId, e.relPath, `${AGENT_NAME[e.agent]} (session outside Spectra)`);
  const spectra = useSpectra.getState();
  const path = litPath(e, spectra.repoId);
  if (!path || !spectra.model) return;
  const actor = actorOf(e.agent);
  spectra.recordActivity(path, 'touch', actor);
  const target = spectra.model.byPath.get(path);
  // As for runs Spectra started: every file the agent touches gets its comet.
  if (target !== undefined && !spectra.prefs.reducedMotion) {
    comets.push({ actor, target, path, at: performance.now() / 1000 });
    if (comets.length > 48) comets.shift();
  }
}

/** Connect observed hook events to the scene (call once). */
export function connectObserved(): () => void {
  return bridge.onObserved(ingestObserved);
}
