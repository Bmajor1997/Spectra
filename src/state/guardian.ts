import { useEffect, useState } from 'react';
import { bridge } from '../bridge';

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

/** The desktop webview's OS, for status wording only (enforcement is decided natively). */
const isLinux = () => /Linux/.test(globalThis.navigator?.userAgent ?? '') && !/Android/.test(globalThis.navigator?.userAgent ?? '');

const listeners = new Set<() => void>();
/** Ask every Guardian status view to re-read now (after a pause, resume or release). */
export const refreshGuardian = () => listeners.forEach((f) => f());

async function status(repoId: string) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<GuardianReport>('guardian_control', { repoId, action: 'status', epoch: 0, capacity: 1 });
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
