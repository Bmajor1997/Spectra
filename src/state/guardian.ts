import { create } from 'zustand';
import { useEffect, useMemo, useState } from 'react';
import { bridge } from '../bridge';
import { CLEAR, sessionId, type Standing } from '../agents/presence';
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
  active: [number, { session: GuardianSession; parent: number | null }][];
  incidents: [GuardianSession, string][];
  audit: string[];
  /** "Approve for this session" decisions still in force for this repository. */
  grants?: { operation: string; exact: boolean }[];
  /** Agent conversations Guardian held for review. */
  heldTalks?: number;
  /** Stop all agents is in force, in every repository (read with the report). */
  stopped?: boolean;
}

export type GuardianTone = 'neutral' | 'ok' | 'warning' | 'error';

/**
 * What Guardian can honestly claim for a worktree. "Monitored" launches run
 * the CLI unsandboxed under the user's account, so they are never labelled
 * protected; only the offline profile has an enforced OS boundary (Linux).
 */
export function guardianStatus(
  report: GuardianReport | null | undefined,
  available: boolean,
  error?: string | null,
  linux = isLinux(),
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

/**
 * States that must be seen from any workspace, for the banner under the top
 * bar. All that apply are listed: a quarantine never hides that everything is
 * stopped, nor the other way round.
 */
export function guardianAlerts(
  report: GuardianReport | null | undefined,
  available: boolean,
  error?: string | null,
): { tone: 'warning' | 'error'; text: string }[] {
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
      ? [{ tone: 'error' as const, text: `${n} agent session${n === 1 ? ' is' : 's are'} quarantined and need${n === 1 ? 's' : ''} your review.` }]
      : []),
    // A quarantine pauses its worktree too: said once.
    ...(report.paused && !n && !report.stopped
      ? [{ tone: 'warning' as const, text: 'This worktree is paused. No agent can start here until you release it.' }]
      : []),
  ];
}

/** The desktop webview's OS, for status wording only (enforcement is decided natively). */
const isLinux = () => /Linux/.test(globalThis.navigator?.userAgent ?? '') && !/Android/.test(globalThis.navigator?.userAgent ?? '');

const listeners = new Set<() => void>();
/** Ask every Guardian status view to re-read now (after a pause, resume or release). */
export const refreshGuardian = () => listeners.forEach((f) => f());

async function status(repoId: string) {
  const { invoke } = await import('@tauri-apps/api/core');
  const [report, stop] = await Promise.all([
    invoke<GuardianReport>('guardian_control', { repoId, action: 'status', epoch: 0, capacity: 1 }),
    // The global stop is not part of the worktree report.
    invoke<number | null>('agent_pause_state'),
  ]);
  return { ...report, stopped: stop !== null };
}

/** Limits Guardian offers for agents running at once. */
const LIMITS_AT_ONCE = [1, 2, 3, 6] as const;

/** The next limit that would admit a launch refused at the ceiling; null for any other message. */
export function nextLimit(message: string): number | null {
  const m = /^Launch ceiling reached: (\d+) of \d+ /.exec(message);
  return m ? (LIMITS_AT_ONCE.find((n) => n > Number(m[1])) ?? null) : null;
}

/** Ask Guardian to raise the limit; resolves once its window approved it, and rejects otherwise. */
export async function raiseLimit(repoId: string, capacity: number) {
  const { epoch } = await status(repoId);
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('guardian_control', { repoId, action: 'capacity', epoch, capacity });
  refreshGuardian();
}

/** Poll Guardian's status for a repository (desktop only). */
export function useGuardianReport(repoId: string | null, everyMs = 5000) {
  const [report, setReport] = useState<GuardianReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const available = bridge.kind === 'tauri';
  useEffect(() => {
    setReport(null);
    setError(null);
    if (!available || !repoId) return;
    let live = true;
    // Only the newest request may update the view, so a slow reply never overwrites a fresher one.
    let latest = 0;
    const refresh = () => {
      const id = ++latest;
      status(repoId)
        .then((r) => {
          if (live && id === latest) {
            setReport(r);
            setError(null);
          }
        })
        .catch((e) => {
          if (!live || id !== latest) return;
          // Drop the last report so a stale status is never shown as current.
          setReport(null);
          setError(e instanceof Error ? e.message : String(e));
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
 * here is simulated: with no report (web build, or the request failed) the
 * sphere is not drawn at all.
 */
export interface GuardianSnapshot {
  paused: boolean;
  monitored: boolean;
  active: GuardianReport['active'];
  incidents: GuardianReport['incidents'];
  /** Agent conversations Guardian held for review (see agents/talks.ts). */
  heldTalks?: number;
  /** Stop all agents is in force (read separately from the worktree report). */
  stopped?: boolean;
}

/**
 * idle: Guardian is enforcing policy but no managed agent is running.
 * monitoring: managed agent runs are under Guardian's control right now.
 * attention: a quarantine, worktree stop or held agent conversation needs the developer.
 */
export type GuardianLevel = 'idle' | 'monitoring' | 'attention';

export function level(s: GuardianSnapshot): GuardianLevel {
  if (s.incidents.length > 0 || s.paused || s.stopped || (s.heldTalks ?? 0) > 0) return 'attention';
  if (s.active.length > 0) return 'monitoring';
  return 'idle';
}

export function describeLevel(s: GuardianSnapshot): string {
  const n = s.active.length;
  switch (level(s)) {
    case 'attention':
      return s.incidents.length > 0
        ? `Guardian · ${s.incidents.length} quarantined · needs your review`
        : s.paused
          ? 'Guardian · this worktree is stopped'
          : s.stopped
            ? 'Guardian · all agents stopped until you resume dispatch'
          : 'Guardian · an agent conversation is held for your review';
    case 'monitoring':
      return `Guardian · supervising ${n} agent run${n === 1 ? '' : 's'}${s.monitored ? ' · unsandboxed' : ''}`;
    default:
      return 'Guardian · no managed agents running';
  }
}

interface GuardianState {
  repo: string | null;
  snapshot: GuardianSnapshot | null;
  set(repo: string, snapshot: GuardianSnapshot | null): void;
}

export const useGuardian = create<GuardianState>((set) => ({
  repo: null,
  snapshot: null,
  set: (repo, snapshot) => set({ repo, snapshot }),
}));

/** Which sessions Guardian holds, and whether anything can start here. */
export function standing(s: GuardianSnapshot | null): Standing {
  if (!s) return CLEAR;
  return {
    quarantined: new Set(s.incidents.flatMap(([who]) => sessionId(who.provider, who.slot) ?? [])),
    stopped: s.paused || !!s.stopped,
  };
}

/** The open repository's `standing`. Without a report nothing is claimed; Guardian's own status says why. */
export function useStanding(): Standing {
  const repoId = useSpectra((s) => s.repoId);
  const snapshot = useGuardian((s) => (s.repo === repoId ? s.snapshot : null));
  return useMemo(() => standing(snapshot), [snapshot]);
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
      status(repoId)
        .then((r) => current() && set(repoId, r))
        .catch(() => current() && set(repoId, null));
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
