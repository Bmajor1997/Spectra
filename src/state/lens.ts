import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import {
  exchanges,
  new_meetings,
  past_presences,
  presences,
  recent_files,
  type Exchange,
  type Facts,
  type Meeting,
  type Presence,
} from '../agents/presence';
import type { TalkInfo } from '../agents/talks';
import { bridge } from '../bridge';
import { changed_files, outermost, with_folders, type MapFilter } from '../scene/lens';
import { by_worst, files_of, node_at, risk_marks, type RiskMark } from '../scene/risks';
import type { SceneModel } from '../scene/model';
import { useAgents } from './agents';
import { useCenter, type Level } from '../guardian/center';
import { findings_of, incidents_of, type Incident } from '../guardian/incidents';
import { guardian_view, useGuardian, useStanding, type GuardianSnapshot } from './guardian';
import { usePlaybackMarks } from './playback';
import { useRiskFeed, type RisksAt } from './risks';
import { surfaces, type Operating } from '../ui/operating';
import { useShell, type Workspace } from './shell';
import { useSpectra } from './store';
import { view_of } from './views';

/**
 * What the map shows for the open view (docs/VIEWS.md): the filter, the changed files in Review,
 * and what Guardian protects in Guardian; and which agents are where, in what state. Replay shows the past:
 * there the filter does not apply, and agents and Guardian come from the record.
 */
interface LensState {
  /** Not saved: a map that starts with most of the repository missing would mislead. */
  filter: MapFilter;
  /** With `risks`: only those of this severity, and only these. */
  set_filter(filter: MapFilter, level?: Level | null, only?: RisksAt | null): void;
  level: Level | null;
  only: RisksAt | null;
  /** Security focus: files with open risks stand out and everything else recedes. */
  focusRisks: boolean;
}
export const useLens = create<LensState>((set) => ({
  filter: 'all',
  set_filter: (filter, level = null, only = null) => set({ filter, level, only }),
  level: null,
  only: null,
  focusRisks: false,
}));
// Another repository starts whole.
useSpectra.subscribe((s, p) => {
  if (s.repoId !== p.repoId) useLens.setState({ filter: 'all', level: null, only: null, focusRisks: false });
});

/** The risks the filter `risks` is narrowed to. */
export const filter_risks = (risks: readonly Incident[], level: Level | null, only: RisksAt | null): readonly Incident[] =>
  risks.filter((r) => (!level || r.severity === level) && (!only || only.ids.includes(r.id)));

const visible_workspace = (w: Workspace, op: Operating): Workspace => (surfaces(op).navigation ? w : 'explorer');
/** The workspace on screen: Ambient and Compact show the live map, whichever workspace is open. */
export function useShownWorkspace(): Workspace {
  const op = useSpectra((s) => s.prefs.operating);
  return useShell((s) => visible_workspace(s.workspace, op));
}
export const shown_workspace = () => visible_workspace(useShell.getState().workspace, useSpectra.getState().prefs.operating);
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
        ? past_presences(past, repoId, model.byPath)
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
function useRecentFiles(model: SceneModel): Trail[] {
  const list = usePresences(model);
  return useMemo(() => {
    const { conversations } = useAgents.getState();
    return list.flatMap((presence) => {
      const c = conversations.get(presence.key);
      return c ? [{ presence, nodes: recent_files(c, model.byPath) }] : [];
    });
  }, [list, model]);
}

/**
 * Stars that stay visible however far out the view is, as text so that it only changes when they do: where
 * agents rest, and what Guardian protects while its view is open. A file with a security risk is not among them: a
 * folder that is drawn stands for it (`useRiskMarks`).
 */
export function usePinnedNodes(model: SceneModel): string {
  const agents = usePresences(model);
  const guarded = useProtectedNodes(model);
  return [...new Set([...agents.map((p) => p.node), ...guarded])].join();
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
  const level = useLens((s) => s.level);
  const only = useLens((s) => s.only);
  const risks = useMapRisks();
  const replaying = useReplaying();
  const trails = useRecentFiles(model);
  // As text: agents report often, and the map is only rebuilt when the files differ.
  const agentFiles =
    filter === 'agents' ? [...new Set(trails.flatMap((t) => [t.presence.node, ...t.nodes]))].join() : '';
  return useMemo(() => {
    if (replaying || filter === 'all') return { filter: 'all', files: null, only: null };
    const files =
      filter === 'changed'
        ? changed_files(model)
        : filter === 'risks'
          ? risk_nodes(model, filter_risks(risks, level, only))
          : agentFiles
            ? agentFiles.split(',').map(Number)
            : [];
    return { filter, files, only: with_folders(model, files) };
  }, [model, filter, level, only, risks, replaying, agentFiles]);
}

/** Security focus is about the files with risks, Review about the changed ones: they stand out, unless there are none. */
export function useEmphasized(model: SceneModel): ReadonlySet<number> | null {
  const review = view_of(useShownWorkspace()).id === 'review';
  const focus = useLens((s) => s.focusRisks);
  const risks = useMapRisks();
  return useMemo(() => {
    const files = focus ? risk_nodes(model, risks) : review ? changed_files(model) : [];
    return files.length ? with_folders(model, files) : null;
  }, [model, review, focus, risks]);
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
      const met = new_meetings(seen, list, (run) => here.some(([, c]) => (c.runs.get(run)?.startedAt ?? 0) > since));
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
export function useGuardianView(): ReturnType<typeof guardian_view> | null {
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
  const [now, set_now] = useState(() => Date.now());
  useEffect(() => {
    set_now(Date.now());
    const timer = setInterval(() => set_now(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [feed]);
  return useMemo(() => {
    if (replaying) return past && { ...past, section: 'Audit History' as const };
    // Not read yet: nothing is claimed either way.
    if (!mine || (!snapshot && !failed)) return null;
    return guardian_view(snapshot, { feed, unreadable: failed || !!error, reviewing, repo: repoId, now });
  }, [replaying, past, mine, snapshot, failed, feed, error, reviewing, repoId, now]);
}

const NONE: readonly number[] = [];

/** The open repository's quarantined sessions, with what Spectra knows about each: from `own`, or the app's own report. */
export function useIncidents(talks: readonly TalkInfo[], own?: GuardianSnapshot | null): Incident[] {
  const repoId = useSpectra((s) => s.repoId);
  const shared = useGuardian((s) => (s.repo === repoId ? s.snapshot : null));
  const report = own === undefined ? shared : own;
  const feed = useCenter((s) => s.feed);
  const version = useAgents((s) => s.version);
  return useMemo(
    () =>
      repoId ? incidents_of({ repoId, report, talks, feed, conversations: useAgents.getState().conversations }) : [],
    // version: conversations change in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [repoId, report, talks, feed, version],
  );
}

/**
 * Every open security risk of this repository, now: Guardian's incidents and what scans found, worst first. The totals
 * and lists come from here, whatever the map shows or is filtered to.
 */
export function useOpenRisks(): readonly Incident[] {
  const repoId = useSpectra((s) => s.repoId);
  const mine = useRiskFeed((s) => s.repo === repoId);
  const scans = useRiskFeed((s) => s.scans);
  const talks = useRiskFeed((s) => s.talks);
  // While Guardian's report cannot be read, a quarantine it had is not taken for released.
  const last = useGuardian((s) => (s.repo === repoId ? (s.snapshot ?? s.last) : null));
  const incidents = useIncidents(mine ? talks : NO_TALKS, last);
  const findings = mine && scans?.length ? found(scans) : NO_RISKS;
  // By what they say: a new event elsewhere gives new but equal incidents, and must not redraw the map.
  const said = useMemo(() => JSON.stringify(incidents), [incidents]);
  return sorted(said, findings);
}

/** The last answer again for the same question: several components ask it, and all must get the same list. */
function remember_last<A extends readonly unknown[], R>(work: (...args: A) => R): (...args: A) => R {
  let last: { args: A; result: R } | null = null;
  return (...args) => {
    if (!last || last.args.some((a, i) => a !== args[i])) last = { args, result: work(...args) };
    return last.result;
  };
}
const found = remember_last(findings_of);
const sorted = remember_last((incidents: string, findings: readonly Incident[]): readonly Incident[] =>
  [...(JSON.parse(incidents) as Incident[]), ...findings].sort(by_worst),
);
const marked = remember_last((model: SceneModel, risks: readonly Incident[], drawn: Float32Array) =>
  risk_marks(model, risks, (i) => drawn[i] > 0),
);

/** The risks to mark on the map: those open now, or in Replay those open at its cursor, from the record. */
export function useMapRisks(): readonly Incident[] {
  const open = useOpenRisks();
  const past = usePlaybackMarks((s) => s.risks);
  return useReplaying() ? past : open;
}
const NO_TALKS: readonly TalkInfo[] = [];
const NO_RISKS: readonly Incident[] = [];
const NO_MARKS: readonly RiskMark[] = [];

const risk_nodes = (model: SceneModel, risks: readonly Incident[]) => [
  ...new Set(risks.flatMap(files_of).map((p) => node_at(model, p))),
];

/** What the map draws now, from render/SpatialScene. */
export const useDrawn = create<{ model: SceneModel | null; drawn: Float32Array | null }>(() => ({
  model: null,
  drawn: null,
}));

const carried = remember_last((now: SceneModel, before: SceneModel, drawn: Float32Array) =>
  Float32Array.from(now.nodes, (n) => drawn[before.byPath.get(n.path) ?? -1] ?? 0),
);

/**
 * What is drawn of `model`. After a rescan, until the map says so itself, what it drew before, by path: without that
 * every mark would go out and start again. Null for a repository that was not drawn yet.
 */
export function drawn_of(model: SceneModel, s: { model: SceneModel | null; drawn: Float32Array | null }) {
  if (!s.model || !s.drawn || s.model.scene.repo.root !== model.scene.repo.root) return null;
  return s.model === model ? s.drawn : carried(model, s.model, s.drawn);
}

/** Where the risks are marked, with what is drawn now: files, and folders for the files in them that are not. */
export function useRiskMarks(model: SceneModel): readonly RiskMark[] {
  const risks = useMapRisks();
  const drawn = useDrawn((s) => drawn_of(model, s));
  return risks.length && drawn ? marked(model, risks, drawn) : NO_MARKS;
}

interface Protection {
  model: SceneModel | null;
  nodes: readonly number[];
  /** Why Guardian's answer for `model` could not be read. It still refuses writes to what it protects. */
  error: string | null;
  /** Guardian is being asked now. */
  reading: boolean;
}
export const useProtection = create<Protection>(() => ({ model: null, nodes: NONE, error: null, reading: false }));

/** Guardian's own rule for these paths, as indices (`guardian_protects`). */
async function ask_guardian(paths: string[]): Promise<number[]> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<number[]>('guardian_protects', { paths });
}

/** The model last asked about: an answer for an earlier one is dropped, and none is asked about twice at once. */
let asked: SceneModel | null = null;

/** Ask Guardian what it protects in `model`. A failure is kept, so that no marks never reads as nothing protected. */
export async function read_protection(model: SceneModel, ask = ask_guardian): Promise<void> {
  if (asked === model) return;
  asked = model;
  useProtection.setState({ reading: true });
  try {
    const nodes = await ask(model.nodes.map((n) => n.path));
    if (asked === model) useProtection.setState({ model, nodes: outermost(model, nodes), error: null });
  } catch (e) {
    if (asked === model) useProtection.setState({ model, nodes: NONE, error: e instanceof Error ? e.message : String(e) });
  } finally {
    if (asked === model) {
      asked = null;
      useProtection.setState({ reading: false });
    }
  }
}

/**
 * What Guardian refuses to save or stage here, from its own rule (`guardian_protects`): a protected folder
 * stands for its contents. Empty until Guardian has answered, when its answer could not be read
 * (`useProtectionError`), and in the browser build.
 */
export function useProtectedNodes(model: SceneModel | null): readonly number[] {
  const inGuardian = useShownWorkspace() === 'guardian';
  const known = useProtection((s) => (s.model === model ? s.nodes : NONE));
  useEffect(() => {
    if (!model || !inGuardian || bridge.kind !== 'tauri' || useProtection.getState().model === model) return;
    void read_protection(model);
  }, [model, inGuardian]);
  return inGuardian ? known : NONE;
}

/**
 * Why the protected files of `model` are not known; null when they are. After a rescan it stays until Guardian
 * answers again: otherwise the warning would go out and be announced anew each time a file changes.
 */
export const protection_error = (s: Protection, model: SceneModel | null): string | null =>
  model && s.model?.scene.repo.root === model.scene.repo.root ? s.error : null;

/** The same for the Guardian view, where the marks are. */
export function useProtectionError(model: SceneModel | null): string | null {
  const inGuardian = useShownWorkspace() === 'guardian';
  const error = useProtection((s) => protection_error(s, model));
  return inGuardian ? error : null;
}
