import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import {
  exchanges,
  newMeetings,
  pastPresences,
  presences,
  trailOf,
  type Exchange,
  type Facts,
  type Meeting,
  type Presence,
} from '../agents/presence';
import type { TalkInfo } from '../agents/talks';
import { bridge } from '../bridge';
import { changedFiles, outermost, withFolders, type MapFilter } from '../scene/lens';
import type { SceneModel } from '../scene/model';
import { useAgents } from './agents';
import { useCenter } from '../guardian/center';
import { incidentsOf, type Incident } from '../guardian/incidents';
import { guardianView, useGuardian, useStanding, type GuardianReport } from './guardian';
import { usePlaybackMarks } from './playback';
import { surfaces, type Operating } from '../ui/operating';
import { useShell, type Workspace } from './shell';
import { useSpectra } from './store';
import { viewOf } from './views';

/**
 * What the map shows for the open view (docs/VIEWS.md): the filter, the changed files in Review,
 * and what Guardian protects in Guardian; and which agents are where, in what state. Replay shows the past:
 * there the filter does not apply, and agents and Guardian come from the record.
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

const shown = (w: Workspace, op: Operating): Workspace => (surfaces(op).navigation ? w : 'explorer');
/** The workspace on screen: Ambient and Compact show the live map, whichever workspace is open. */
export function useShownWorkspace(): Workspace {
  const op = useSpectra((s) => s.prefs.operating);
  return useShell((s) => shown(s.workspace, op));
}
export const shownWorkspace = () => shown(useShell.getState().workspace, useSpectra.getState().prefs.operating);
export const useReplaying = () => useShownWorkspace() === 'replay';

/** Exchanges between agents that are open now, and those that just carried a message. */
export const useExchanges = create<{ list: readonly Exchange[]; meetings: readonly Meeting[] }>(() => ({
  list: [],
  meetings: [],
}));

/** Everything a session's state depends on besides its own record. */
export function useFacts(): Facts {
  const standing = useStanding();
  const { list, meetings } = useExchanges();
  const version = useAgents((s) => s.version);
  return useMemo(
    () => ({ standing, exchanges: list, meetings, now: Date.now() }),
    // version: time matters only when something happened (state/agents bumps it when "completed" is over).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [standing, list, meetings, version],
  );
}

/** The agents to show on the map: now, or in Replay as the record has them at its cursor. */
export function usePresences(model: SceneModel): Presence[] {
  const repoId = useSpectra((s) => s.repoId);
  const replaying = useReplaying();
  const past = usePlaybackMarks((s) => s.agents);
  const facts = useFacts();
  return useMemo(
    () =>
      replaying
        ? pastPresences(past, repoId, model.byPath)
        : // `facts` is new whenever a conversation changed: they are updated in place.
          presences(useAgents.getState().conversations, repoId, model.byPath, facts),
    [facts, repoId, replaying, past, model],
  );
}

interface Trail {
  presence: Presence;
  nodes: number[];
}

/** Where each agent on the map has been in its latest run. */
function useTrails(model: SceneModel): Trail[] {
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
 * agents rest, what an open incident touched, and what Guardian protects while its view is open.
 */
export function useMarkedStars(model: SceneModel): string {
  const agents = usePresences(model);
  const guarded = useProtectedNodes(model);
  const affected = useAffectedNodes(model);
  return [...new Set([...agents.map((p) => p.node), ...affected, ...guarded])].join();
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
  const review = viewOf(useShownWorkspace()).id === 'review';
  return useMemo(() => {
    const files = review ? changedFiles(model) : [];
    return files.length ? withFolders(model, files) : null;
  }, [model, review]);
}

/** How long two agents are together after a message was carried between them. */
const MEET_MS = 6500;

/** Keep `useExchanges` in step with the native record (call once, in the app). */
export function useExchangeFeed() {
  const repoId = useSpectra((s) => s.repoId);
  // One agent alone exchanges nothing: nothing is asked until a second one has a transcript.
  const several = useAgents(
    (s) => !!repoId && [...s.conversations].filter(([k, c]) => k.startsWith(repoId + '/') && c.runs.size).length > 1,
  );
  useEffect(() => {
    if (!repoId || !several || bridge.kind !== 'tauri') return;
    let live = true;
    let seen: Set<string> | null = null;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const read = async () => {
      const { invoke } = await import('@tauri-apps/api/core');
      const talks = await invoke<TalkInfo[]>('relay_talks', { repoId });
      if (!live) return;
      const { repo, snapshot } = useGuardian.getState();
      const active = repo === repoId ? (snapshot?.active ?? []) : [];
      const here = [...useAgents.getState().conversations].filter(([k]) => k.startsWith(repoId + '/'));
      const list = exchanges(talks, active, here);
      const since = Date.now() - MEET_MS;
      const met = newMeetings(seen, list, (run) => here.some(([, c]) => (c.runs.get(run)?.startedAt ?? 0) > since));
      seen = new Set([...(seen ?? []), ...list.map((x) => x.message)]);
      const before = useExchanges.getState();
      if (JSON.stringify(before.list) === JSON.stringify(list) && !met.length) return;
      useExchanges.setState({ list, meetings: [...before.meetings, ...met] });
      if (!met.length) return;
      const over = setTimeout(() => {
        timers.delete(over);
        useExchanges.setState((s) => ({ meetings: s.meetings.filter((m) => !met.includes(m)) }));
      }, MEET_MS);
      timers.add(over);
    };
    // A failed read shows no exchange rather than an old one.
    const refresh = () => void read().catch(() => live && useExchanges.setState({ list: [], meetings: [] }));
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => {
      live = false;
      clearInterval(timer);
      timers.forEach(clearTimeout);
      useExchanges.setState({ list: [], meetings: [] });
    };
  }, [repoId, several]);
}

/** Guardian on the map: from its report and feed, or in Replay from the record. Null where there is no Guardian. */
export function useGuardianView(): ReturnType<typeof guardianView> | null {
  const repoId = useSpectra((s) => s.repoId);
  const replaying = useReplaying();
  const past = usePlaybackMarks((s) => s.guardian);
  const mine = useGuardian((s) => s.repo === repoId);
  const { snapshot, failed } = useGuardian();
  const { feed, error, section } = useCenter();
  const reviewing =
    useShownWorkspace() === 'guardian' &&
    (section === 'Threats and Incidents' || section === 'Quarantine and Recovery');
  // A warning and a recovery fade with time, not with an event.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [feed]);
  return useMemo(() => {
    if (replaying) return past && { ...past, section: 'Audit History' as const };
    // Not read yet: nothing is claimed either way.
    if (!mine || (!snapshot && !failed)) return null;
    return guardianView(snapshot, { feed, unreadable: failed || !!error, reviewing, repo: repoId, now });
  }, [replaying, past, mine, snapshot, failed, feed, error, reviewing, repoId, now]);
}

const NONE: readonly number[] = [];

/** The open repository's quarantined sessions, with what Spectra knows about each: from `own`, or the app's own report. */
export function useIncidents(talks: readonly TalkInfo[], own?: GuardianReport | null): Incident[] {
  const repoId = useSpectra((s) => s.repoId);
  const shared = useGuardian((s) => (s.repo === repoId ? s.snapshot : null));
  const report = own === undefined ? shared : own;
  const feed = useCenter((s) => s.feed);
  const version = useAgents((s) => s.version);
  return useMemo(
    () => (repoId ? incidentsOf({ repoId, report, talks, feed, conversations: useAgents.getState().conversations }) : []),
    // version: conversations change in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [repoId, report, talks, feed, version],
  );
}

/** Files on the map that quarantined agents reported changing, in every view until they are released. Replay shows the past. */
export function useAffectedNodes(model: SceneModel): readonly number[] {
  const incidents = useIncidents(NO_TALKS);
  const replaying = useReplaying();
  // As text, so that what depends on it only changes when the files do.
  const nodes = replaying
    ? ''
    : [...new Set(incidents.flatMap((i) => (i.changed ?? []).flatMap((p) => model.byPath.get(p) ?? [])))].join();
  return useMemo(() => (nodes ? nodes.split(',').map(Number) : NONE), [nodes]);
}
const NO_TALKS: readonly TalkInfo[] = [];

const useProtection = create<{ model: SceneModel | null; nodes: readonly number[] }>(() => ({
  model: null,
  nodes: NONE,
}));

/**
 * What Guardian refuses to save or stage here, from its own rule (`guardian_protects`): a protected folder
 * stands for its contents. Empty until Guardian has answered, and in the browser build.
 */
export function useProtectedNodes(model: SceneModel | null): readonly number[] {
  const inGuardian = useShownWorkspace() === 'guardian';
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
