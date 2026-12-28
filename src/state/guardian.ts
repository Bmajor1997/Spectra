import { create } from 'zustand';
import { useEffect, useMemo, useState } from 'react';
import { bridge } from '../bridge';
import { CLEAR, session_id, type Standing } from '../agents/presence';
import type { Activity, PendingInfo, Section } from '../guardian/center';
import { useSpectra } from './store';

interface GuardianSession {
  provider: string;
  slot: number;
}

/** The native `guardian_control` status report (see src-tauri/src/guardian.rs). */
export interface GuardianReport {
  epoch: number;
  paused: boolean;
  monitored: boolean;
  capacity: number;
  relayUsed: number;
  running?: number;
  relayConflict?: boolean;
  completedRuns?: number[];
  active: [number, { session: GuardianSession; parent: number | null }][];
  incidents: [GuardianSession, string][];
  audit: string[];
  /** "Approve for this session" decisions still in force for this repository. */
  grants?: { operation: string; exact: boolean }[];
  /** Agent conversations Guardian held for review. */
  heldTalks?: number;
  /** The audit journal does not match its checkpoint, until the developer accepts it. */
  auditMismatch?: boolean;
  /** Stop all agents is in force, in every repository (read with the report). */
  stopped?: boolean;
  /** Approvals Guardian has open (read with the report). */
  pending?: PendingInfo[];
}

export type GuardianTone = 'neutral' | 'ok' | 'warning' | 'error';

/**
 * What Guardian can honestly claim for a worktree. "Monitored" launches run
 * the CLI unsandboxed under the user's account, so they are never labelled
 * protected; only the offline profile has an enforced OS boundary (Linux).
 */
export function guardian_status(
  report: GuardianReport | null | undefined,
  available: boolean,
  error?: string | null,
  linux = is_linux(),
): { label: string; detail: string; tone: GuardianTone } {
  if (!available) return { label: 'Unavailable', detail: 'Guardian runs in the desktop app only.', tone: 'neutral' };
  // A failed read never falls back to an older report: the state is unknown.
  if (error) return { label: 'Status unknown', detail: `Guardian status could not be read: ${error}`, tone: 'error' };
  if (!report) return { label: 'Checking', detail: 'Reading the native Guardian state.', tone: 'neutral' };
  if (report.incidents.length)
    return {
      label: `${report.incidents.length} quarantined`,
      detail: 'A session is held after an incident. Review it in Guardian before releasing.',
      tone: 'error',
    };
  if (report.stopped)
    return {
      label: 'All agents stopped',
      detail: 'New agent prompts are refused in every repository until you resume dispatch.',
      tone: 'error',
    };
  if (report.paused) return { label: 'Worktree paused', detail: 'Managed dispatch is stopped for this worktree.', tone: 'warning' };
  if (report.monitored)
    return {
      label: 'Monitoring only',
      detail: 'Monitored mode runs agent CLIs unsandboxed under your account. Launches are approved and recorded, not contained.',
      tone: 'warning',
    };
  if (!linux)
    return {
      label: 'Offline profile unavailable',
      detail: 'The offline profile’s OS boundary exists on Linux only; on this system Guardian refuses managed launches under it.',
      tone: 'warning',
    };
  return {
    label: 'Offline profile',
    detail: 'Managed launches need native approval and run without network or host files (Linux only).',
    tone: 'ok',
  };
}

export interface GuardianAlert {
  tone: 'warning' | 'error';
  text: string;
  /** The incident it is about, for a link to its card. */
  incident?: string;
  /** Runs of quarantined sessions that still go on: to stop from where it is said. */
  running?: { run: number; id: string }[];
}

/** Runs of quarantined sessions that are still in Guardian's report. */
const still_running = (s: Pick<GuardianReport, 'active' | 'incidents'>) =>
  s.active.flatMap(([run, { session }]) =>
    s.incidents.some(([who]) => who.provider === session.provider && who.slot === session.slot)
      ? [{ run, id: session_id(session.provider, session.slot) ?? `${session.provider} ${session.slot}` }]
      : [],
  );

/** The incident to look at first: one that still runs, else the first. */
const first_incident = (s: Pick<GuardianReport, 'active' | 'incidents'>) => {
  const who = s.incidents[0]?.[0];
  return still_running(s)[0]?.id ?? (who && (session_id(who.provider, who.slot) ?? `${who.provider} ${who.slot}`));
};

/**
 * States that must be seen from any workspace, for the banner under the top
 * bar. All that apply are listed: a quarantine never hides that everything is
 * stopped, nor the other way round.
 */
export function guardian_alerts(
  report: GuardianReport | null | undefined,
  available: boolean,
  error?: string | null,
): GuardianAlert[] {
  if (!available) return [];
  if (error)
    return [{ tone: 'error', text: 'Guardian’s status cannot be read. Treat agent runs as unsupervised until it returns.' }];
  if (!report) return [];
  const n = report.incidents.length;
  return [
    ...(report.stopped
      ? [{ tone: 'error' as const, text: 'All agents are stopped. New prompts are refused in every repository until you resume dispatch.' }]
      : []),
    ...(n
      ? [
          {
            tone: 'error' as const,
            text: `${n} agent session${n === 1 ? ' is' : 's are'} quarantined and need${n === 1 ? 's' : ''} your review.`,
            incident: first_incident(report),
            running: still_running(report),
          },
        ]
      : []),
    // A quarantine pauses its worktree too: said once.
    ...(report.paused && !n && !report.stopped
      ? [{ tone: 'warning' as const, text: 'This worktree is paused. No agent can start here until you release it.' }]
      : []),
  ];
}

/** The desktop webview's OS, for status wording only (enforcement is decided natively). */
const is_linux = () => /Linux/.test(globalThis.navigator?.userAgent ?? '') && !/Android/.test(globalThis.navigator?.userAgent ?? '');

const listeners = new Set<() => void>();
/** Ask every Guardian status view to re-read now (after a pause, resume or release). */
export const refresh_guardian = () => listeners.forEach((f) => f());

async function read_status(repoId: string) {
  const { invoke } = await import('@tauri-apps/api/core');
  const [report, stop, pending] = await Promise.all([
    invoke<GuardianReport>('guardian_control', { repoId, action: 'status', epoch: 0, capacity: 1 }),
    // The global stop is not part of the worktree report.
    invoke<number | null>('agent_pause_state'),
    invoke<PendingInfo[]>('guardian_pending'),
  ]);
  return { ...report, stopped: stop !== null, pending };
}

/** Limits Guardian offers for agents running at once. */
const LIMITS_AT_ONCE = [1, 2, 3, 6] as const;

/** The next limit that would admit a launch refused at the ceiling; null for any other message. */
export function next_limit(message: string): number | null {
  const m = /^Launch ceiling reached: (\d+) of \d+ /.exec(message);
  return m ? (LIMITS_AT_ONCE.find((n) => n > Number(m[1])) ?? null) : null;
}

/** Guardian holds the worktree when a handoff is refused, so a full limit is found before one is sent. */
export async function require_room(repoId: string) {
  const { invoke } = await import('@tauri-apps/api/core');
  const report = await invoke<GuardianReport>('guardian_control', { repoId, action: 'status', epoch: 0, capacity: 1 });
  const { running: activeEverywhere, capacity, relayConflict } = report;
  if (activeEverywhere === undefined || relayConflict === undefined) throw Error('Guardian capacity is unavailable.');
  if (activeEverywhere >= capacity)
    throw Error(
      `Launch ceiling reached: ${activeEverywhere} of ${capacity} agent runs are active. Wait for one to end, then approve this request.`,
    );
  // A local transcript can outlive Guardian's native record after a pause or policy change.
  if (relayConflict) throw Error('Wait for the cloud review or controlled task to finish before relaying.');
  if (report.paused) throw Error('The worktree is paused.');
  return report.completedRuns ?? [];
}

/** Ask Guardian to raise the limit; resolves once its window approved it, and rejects otherwise. */
export async function raise_limit(repoId: string, capacity: number) {
  const { epoch } = await read_status(repoId);
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('guardian_control', { repoId, action: 'capacity', epoch, capacity });
  refresh_guardian();
}

/** Poll Guardian's status for a repository (desktop only). */
export function useGuardianReport(repoId: string | null, everyMs = 5000) {
  const [report, set_report] = useState<GuardianReport | null>(null);
  const [error, set_error] = useState<string | null>(null);
  const available = bridge.kind === 'tauri';
  useEffect(() => {
    set_report(null);
    set_error(null);
    if (!available || !repoId) return;
    let live = true;
    // Only the newest request may update the view, so a slow reply never overwrites a fresher one.
    let latest = 0;
    const refresh = () => {
      const id = ++latest;
      read_status(repoId)
        .then((r) => {
          if (live && id === latest) {
            set_report(r);
            set_error(null);
          }
        })
        .catch((e) => {
          if (!live || id !== latest) return;
          // Drop the last report so a stale status is never shown as current.
          set_report(null);
          set_error(e instanceof Error ? e.message : String(e));
        });
    };
    refresh();
    listeners.add(refresh);
    const timer = setInterval(refresh, everyMs);
    return () => {
      live = false;
      listeners.delete(refresh);
      clearInterval(timer);
    };
  }, [repoId, available, everyMs]);
  return { report, error, available };
}


/**
 * Guardian's real state for the spatial view, from the same native report the
 * Guardian section shows (`guardian_control` with action "status"). Nothing
 * here is simulated: the web build has no Guardian and draws none, and a report
 * that could not be read is shown as unavailable.
 */
export interface GuardianSnapshot {
  completedRuns?: number[];
  paused: boolean;
  monitored: boolean;
  active: GuardianReport['active'];
  incidents: GuardianReport['incidents'];
  /** Agent conversations Guardian held for review (see agents/talks.ts). */
  heldTalks?: number;
  auditMismatch?: boolean;
  /** Stop all agents is in force (read separately from the worktree report). */
  stopped?: boolean;
  /** Approvals Guardian has open. */
  pending?: Pick<PendingInfo, 'title' | 'initiator'>[];
}

/** Guardian's state on the map. Only `ready` and `monitoring` are calm; see `guardian_view` for what each rests on. */
export type GuardianLevel =
  | 'ready'
  | 'monitoring'
  | 'approval'
  | 'halted'
  | 'warning'
  | 'critical'
  | 'containing'
  | 'contained'
  | 'investigating'
  | 'recovering'
  | 'recovered'
  | 'failure'
  | 'unavailable';

export interface GuardianSignals {
  /** Guardian's activity feed (guardian/center), oldest first. */
  feed: readonly Pick<Activity, 'event' | 'atMs' | 'repo' | 'actor' | 'outcome' | 'resource'>[];
  /** The report or the feed could not be read. */
  unreadable: boolean;
  /** The developer has the incidents open. */
  reviewing: boolean;
  repo: string | null;
  now: number;
}
export const QUIET: GuardianSignals = { feed: [], unreadable: false, reviewing: false, repo: null, now: 0 };

/** Refusals and violations that are a warning for a while; they need no decision. */
const WARNS = new Set(['blocked', 'sharing-blocked', 'assignment-out-of-scope', 'read-only-write']);
const WARN_MS = 5 * 60_000;
const RECOVERED_MS = 20_000;
/** Agents can start again. A worktree that was only stopped, with no quarantine, logs its release as a policy change. */
export const is_release = (e: { event: string; outcome: string }) =>
  e.event === 'release-hold' ||
  e.event === 'resume-consent' ||
  (e.event === 'policy-changed' && e.outcome === 'Holds released');
/** Titles of the approvals that end a hold (src-tauri/src/guardian.rs, lib.rs). */
const RECOVERY = new Set(['Release holds', 'Resume agent dispatch']);

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * What Guardian's records say, most serious first. It never looks calm on a guess: without a report it is
 * unavailable, a stop signal that was not confirmed is a failure, and a quarantine is contained only once the
 * report shows no run of that session.
 */
export function guardian_view(
  s: GuardianSnapshot | null,
  x: GuardianSignals = QUIET,
): { level: GuardianLevel; text: string; section: Section; incident?: string } {
  const say = (level: GuardianLevel, text: string, section: Section = 'Overview', incident?: string) => ({
    level,
    text,
    section,
    ...(incident ? { incident } : {}),
  });
  if (!s || x.unreadable) return say('unavailable', 'status cannot be read: treat agents as unsupervised');
  const here = x.feed.filter((a) => a.repo === null || a.repo === x.repo);
  // Settled only when that very run is gone from the report. Its subject is "<repository>/<run>".
  const unconfirmed = new Set(
    here.flatMap((a) => (a.event === 'signal-unconfirmed' ? [Number(a.resource.split('/').at(-1))] : [])),
  );
  if (s.active.some(([run]) => unconfirmed.has(run)))
    return say('failure', 'a stop could not be confirmed: check the process', 'Quarantine and Recovery');
  const running = new Set(still_running(s).map((r) => r.id)).size;
  if (running)
    return say('containing', `stopping ${plural(running, 'quarantined agent')}`, 'Threats and Incidents', first_incident(s));
  if (s.auditMismatch)
    return say('critical', 'the audit journal does not match its checkpoint', 'Audit History');
  if (s.pending?.some((p) => RECOVERY.has(p.title)))
    return say('recovering', 'waiting for you to approve the release', 'Authorizations');
  if (s.incidents.length) {
    const n = `${s.incidents.length} quarantined`;
    return x.reviewing
      ? say('investigating', `${n} · you are reviewing it`, 'Threats and Incidents', first_incident(s))
      : say('contained', `${n}, none running · needs your review`, 'Threats and Incidents', first_incident(s));
  }
  if ((s.heldTalks ?? 0) > 0)
    return say('warning', 'an agent conversation is held for your review', 'Threats and Incidents');
  if (here.some((a) => WARNS.has(a.event) && x.now - a.atMs < WARN_MS))
    return say('warning', 'refused or flagged something in the last minutes', 'Live Activity');
  if (s.pending?.length) return say('approval', `${plural(s.pending.length, 'approval')} waiting for you`, 'Authorizations');
  // A stop was asked for, and it is not over before the last run is gone.
  if ((s.stopped || s.paused) && s.active.length)
    return say('warning', `${plural(s.active.length, 'agent run')} still going after the stop`, 'Quarantine and Recovery');
  if (s.stopped) return say('halted', 'all agents stopped until you resume dispatch', 'Quarantine and Recovery');
  if (s.paused) return say('halted', 'this worktree is stopped', 'Quarantine and Recovery');
  if (here.some((a) => is_release(a) && x.now - a.atMs < RECOVERED_MS))
    return say('recovered', 'released: agents can start again', 'Quarantine and Recovery');
  if (s.active.length)
    return say(
      'monitoring',
      s.monitored
        ? `watching ${plural(s.active.length, 'agent run')} · unsandboxed, not contained`
        : `supervising ${plural(s.active.length, 'agent run')}`,
    );
  return say('ready', 'no managed agents running');
}

interface GuardianState {
  repo: string | null;
  snapshot: GuardianSnapshot | null;
  /** The last read failed: there is no report, and not only not yet. */
  failed: boolean;
  /** The last report there was. Not for what holds now: only so that what was held is not taken for released. */
  last: GuardianSnapshot | null;
  set(repo: string, snapshot: GuardianSnapshot | null, failed?: boolean): void;
}

export const useGuardian = create<GuardianState>((set) => ({
  repo: null,
  snapshot: null,
  failed: false,
  last: null,
  set: (repo, snapshot, failed = false) =>
    set((s) => ({ repo, snapshot, failed, last: snapshot ?? (s.repo === repo ? s.last : null) })),
}));

/** Which sessions Guardian holds, and whether anything can start here. */
export function standing(s: GuardianSnapshot | null, failed = false): Standing {
  if (!s) return failed ? { ...CLEAR, unknown: true } : CLEAR;
  return {
    quarantined: new Map(
      s.incidents.flatMap(([who, why]) => {
        const id = session_id(who.provider, who.slot);
        return id ? [[id, why] as const] : [];
      }),
    ),
    stopped: !!s.stopped,
    paused: s.paused,
    unknown: false,
  };
}

/** The transcript can survive a release, but it does not authorize another handoff. */
export function retains_answer(snapshot: GuardianSnapshot | null, id: number | null) {
  return !!snapshot && !snapshot.paused && !snapshot.stopped && id !== null && !!snapshot.completedRuns?.includes(id);
}

/** The open repository's `standing`. */
export function useStanding(): Standing {
  const repoId = useSpectra((s) => s.repoId);
  const snapshot = useGuardian((s) => (s.repo === repoId ? s.snapshot : null));
  const failed = useGuardian((s) => s.repo === repoId && s.failed);
  return useMemo(() => standing(snapshot, failed), [snapshot, failed]);
}

/** Keep `useGuardian` in step with the native report for the open repository (call once, in the app). */
export function useGuardianSnapshot(everyMs = 5000) {
  const repoId = useSpectra((s) => s.repoId);
  const set = useGuardian((s) => s.set);
  useEffect(() => {
    if (!repoId || !bridge.canRunAgents) return;
    let live = true;
    let latest = 0;
    const read = () => {
      const id = ++latest;
      const current = () => live && id === latest;
      read_status(repoId)
        .then((r) => current() && set(repoId, r))
        .catch(() => current() && set(repoId, null, true));
    };
    read();
    listeners.add(read);
    const timer = setInterval(read, everyMs);
    return () => {
      live = false;
      listeners.delete(read);
      clearInterval(timer);
      set(repoId, null);
    };
  }, [repoId, set, everyMs]);
}
