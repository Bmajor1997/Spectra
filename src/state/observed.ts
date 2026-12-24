import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { bridge, type AgentKind, type ObservedEvent, type ObserveStatus } from '../bridge';
import { actor_of, AGENT_NAME } from '../agents/conversation';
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
export function observed_path(e: ObservedEvent, repoId: string | null): string | null {
  if (e.kind !== 'fileTouched' || !e.relPath || !repoId || e.repoId !== repoId) return null;
  return e.relPath;
}

function ingest_observed(e: ObservedEvent) {
  useObserved.getState().note(e);
  if (e.kind === 'fileTouched' && e.relPath && e.repoId && e.op && ['create', 'write', 'edit', 'delete'].includes(e.op))
    useGenesis.getState().touched(e.repoId, e.relPath, `${AGENT_NAME[e.agent]} (session outside Spectra)`);
  const spectra = useSpectra.getState();
  const path = observed_path(e, spectra.repoId);
  if (!path || !spectra.model) return;
  const actor = actor_of(e.agent);
  spectra.record_activity(path, 'touch', actor);
  const target = spectra.model.byPath.get(path);
  // As for runs Spectra started: every file the agent touches gets its comet.
  if (target !== undefined && !spectra.prefs.reducedMotion) {
    comets.push({ actor, target, path, at: performance.now() / 1000 });
    if (comets.length > 48) comets.shift();
  }
}

/** Connect observed hook events to the scene (call once). */
export function connect_observed(): () => void {
  return bridge.on_observed(ingest_observed);
}

/** A session that said nothing for this long is not shown as here any more: its end may not have been reported. */
const QUIET_MS = 30 * 60_000;

export interface Outside {
  agent: AgentKind;
  sessions: number;
  working: number;
}

/** Agents at work in a repository that Spectra did not start, one line for each kind. */
export function outside_agents(sessions: ObserveStatus['sessions'], repoId: string, now: number): Outside[] {
  const out = new Map<AgentKind, Outside>();
  for (const s of sessions) {
    if (s.repoId !== repoId || s.state === 'ended' || now - s.lastAt > QUIET_MS) continue;
    const o = out.get(s.agent) ?? { agent: s.agent, sessions: 0, working: 0 };
    out.set(s.agent, { ...o, sessions: o.sessions + 1, working: o.working + (s.state === 'working' ? 1 : 0) });
  }
  return [...out.values()];
}

/** The same, kept up to date for the open repository. */
export function useOutside(repoId: string | null): Outside[] {
  const version = useObserved((s) => s.version);
  const [seen, set_seen] = useState<{ repoId: string; list: Outside[] } | null>(null);
  useEffect(() => {
    if (!repoId) return;
    let live = true;
    const read = () =>
      bridge.observe_status().then(
        (s) => live && set_seen({ repoId, list: outside_agents(s?.sessions ?? [], repoId, Date.now()) }),
        () => live && set_seen(null),
      );
    void read();
    const t = setInterval(() => void read(), 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [repoId, version]);
  return seen && seen.repoId === repoId ? seen.list : [];
}
