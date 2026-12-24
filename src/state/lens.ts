import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { exchanges, presences, trailOf, type Exchange, type Presence } from '../agents/presence';
import type { TalkInfo } from '../agents/talks';
import { bridge } from '../bridge';
import { changedFiles, outermost, withFolders, type MapFilter } from '../scene/lens';
import type { SceneModel } from '../scene/model';
import { useAgents } from './agents';
import { useGuardian, useStanding } from './guardian';
import { useShell } from './shell';
import { useSpectra } from './store';
import { viewOf } from './views';

/**
 * What the map shows for the open view (docs/VIEWS.md): the filter, the changed files in Review, the
 * agents' trails and exchanges in Agents, and what Guardian protects in Guardian. Replay shows the past,
 * so none of it applies there.
 */
interface LensState {
  /** Not saved: a map that starts with most of the repository missing would mislead. */
  filter: MapFilter;
  setFilter(filter: MapFilter): void;
}
export const useLens = create<LensState>((set) => ({
  filter: 'all',
  setFilter: (filter) => set({ filter }),
}));
// Another repository starts whole.
useSpectra.subscribe((s, p) => {
  if (s.repoId !== p.repoId) useLens.setState({ filter: 'all' });
});

const useReplaying = () => useShell((s) => s.workspace === 'replay');

/** The agents to show on the map now, live only. */
export function usePresences(model: SceneModel): Presence[] {
  const version = useAgents((s) => s.version);
  const repoId = useSpectra((s) => s.repoId);
  const replaying = useReplaying();
  const standing = useStanding();
  return useMemo(
    () => (replaying ? [] : presences(useAgents.getState().conversations, repoId, model.byPath, standing)),
    // version: conversations are updated in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, repoId, replaying, model, standing],
  );
}

export interface Trail {
  presence: Presence;
  nodes: number[];
}

/** Trails drawn at once: the agents that work, then the most recent. */
export const MAX_TRAILS = 6;

/** Where each agent on the map has been in its latest run. */
export function useTrails(model: SceneModel): Trail[] {
  const list = usePresences(model);
  return useMemo(() => {
    const { conversations } = useAgents.getState();
    return list.flatMap((presence) => {
      const c = conversations.get(presence.key);
      return c ? [{ presence, nodes: trailOf(c, model.byPath) }] : [];
    });
  }, [list, model]);
}

/**
 * Stars that stay visible however far out the view is, as text so that it only changes when they do: where
 * agents rest, what a trail goes through, and what Guardian protects while its view is open.
 */
export function useMarkedStars(model: SceneModel): string {
  const agents = useShell((s) => viewOf(s.workspace).id === 'agents');
  const trails = useTrails(model);
  const guarded = useProtectedNodes(model);
  const through = agents ? trails.slice(0, MAX_TRAILS).flatMap((t) => t.nodes) : [];
  return [...new Set([...trails.map((t) => t.presence.node), ...through, ...guarded])].join();
}

export interface MapFilterState {
  filter: MapFilter;
  /** The files the map is filtered to; null when it shows everything. */
  files: readonly number[] | null;
  /** Those with the folders above them: everything that is drawn. */
  only: ReadonlySet<number> | null;
}

export function useMapFilter(model: SceneModel): MapFilterState {
  const filter = useLens((s) => s.filter);
  const replaying = useReplaying();
  const trails = useTrails(model);
  // As text: agents report often, and the map is only rebuilt when the files differ.
  const agentFiles =
    filter === 'agents' ? [...new Set(trails.flatMap((t) => [t.presence.node, ...t.nodes]))].join() : '';
  return useMemo(() => {
    if (replaying || filter === 'all') return { filter: 'all', files: null, only: null };
    const files = filter === 'changed' ? changedFiles(model) : agentFiles ? agentFiles.split(',').map(Number) : [];
    return { filter, files, only: withFolders(model, files) };
  }, [model, filter, replaying, agentFiles]);
}

/** Review is about the changed files: they stand out, unless there are none. */
export function useLit(model: SceneModel): ReadonlySet<number> | null {
  const review = useShell((s) => viewOf(s.workspace).id === 'review');
  return useMemo(() => {
    const files = review ? changedFiles(model) : [];
    return files.length ? withFolders(model, files) : null;
  }, [model, review]);
}

/** Exchanges between agents that are open now, while the Agents view is. */
export const useExchanges = create<{ list: Exchange[] }>(() => ({ list: [] }));
export function useExchangeFeed() {
  const repoId = useSpectra((s) => s.repoId);
  const shown = useShell((s) => viewOf(s.workspace).id === 'agents');
  useEffect(() => {
    if (!repoId || !shown || bridge.kind !== 'tauri') return;
    let live = true;
    const read = async () => {
      const { invoke } = await import('@tauri-apps/api/core');
      const talks = await invoke<TalkInfo[]>('relay_talks', { repoId });
      const { repo, snapshot } = useGuardian.getState();
      const active = repo === repoId ? (snapshot?.active ?? []) : [];
      const here = [...useAgents.getState().conversations].filter(([k]) => k.startsWith(repoId + '/'));
      if (live) useExchanges.setState({ list: exchanges(talks, active, here) });
    };
    // A failed read shows no exchange rather than an old one.
    const refresh = () => void read().catch(() => live && useExchanges.setState({ list: [] }));
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => {
      live = false;
      clearInterval(timer);
      useExchanges.setState({ list: [] });
    };
  }, [repoId, shown]);
}

const NONE: readonly number[] = [];
const useProtection = create<{ model: SceneModel | null; nodes: readonly number[] }>(() => ({
  model: null,
  nodes: NONE,
}));

/**
 * What Guardian refuses to save or stage here, from its own rule (`guardian_protects`): a protected folder
 * stands for its contents. Empty until Guardian has answered, and in the browser build.
 */
export function useProtectedNodes(model: SceneModel | null): readonly number[] {
  const inGuardian = useShell((s) => s.workspace === 'guardian');
  const known = useProtection((s) => (s.model === model ? s.nodes : NONE));
  useEffect(() => {
    if (!model || !inGuardian || bridge.kind !== 'tauri' || useProtection.getState().model === model) return;
    let live = true;
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke<number[]>('guardian_protects', { paths: model.nodes.map((n) => n.path) }))
      .then((nodes) => live && useProtection.setState({ model, nodes: outermost(model, nodes) }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [model, inGuardian]);
  return inGuardian ? known : NONE;
}
