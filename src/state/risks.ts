import { useEffect } from 'react';
import { create } from 'zustand';
import type { TalkInfo } from '../agents/talks';
import { bridge, type Scan } from '../bridge';
import type { Level } from '../guardian/center';
import type { Incident } from '../guardian/incidents';
import { byWorst, filesOf, nodeAt } from '../scene/risks';
import { useGuardian } from './guardian';
import { useShell } from './shell';
import { useSpectra } from './store';
import { mapBeside } from './views';

/**
 * What the open repository's security scans last reported, and the conversations Guardian holds. Both are the native
 * side's records (spectra-core `findings`, `talks`): this only keeps the last answer. state/lens joins them with
 * Guardian's quarantines into the one list of open risks.
 */
interface RiskFeed {
  repo: string | null;
  /** The last result of each scan command; null until read, and where there is no desktop app. */
  scans: readonly Scan[] | null;
  /** Being read: a scan has just ended, or the repository was opened. */
  reading: boolean;
  /** The saved findings could not be read: how many are open is not known. */
  failed: boolean;
  /** Findings were lost with a damaged file, and the scans may not have been run again. */
  lost: boolean;
  talks: readonly TalkInfo[];
  /** The held conversations could not be read. */
  talksFailed: boolean;
}
const EMPTY: Omit<RiskFeed, 'repo'> = { scans: null, reading: false, failed: false, lost: false, talks: [], talksFailed: false };
/** Until findings that could not be read are read again. */
const RETRY_MS = 10_000;
export const useRiskFeed = create<RiskFeed>(() => ({ repo: null, ...EMPTY }));

/**
 * What was on screen, with `now` in it, while the saved findings cannot be read: only the scans that ended since are
 * known then. One that did not get through closes nothing here either.
 */
export function overlay(before: readonly Scan[], now: readonly Scan[]): Scan[] {
  const at = (f: Scan['findings'][number]) => JSON.stringify([f.path, f.code, f.message]);
  const fresh = now.map((s) => {
    const old = before.find((b) => b.command === s.command);
    if (!old || !(s.incomplete || s.unplaced)) return s;
    const named = new Set(s.findings.map(at));
    return { ...s, findings: [...s.findings, ...old.findings.filter((f) => !named.has(at(f)))] };
  });
  return [...fresh, ...before.filter((b) => !now.some((s) => s.command === b.command))];
}

/** Keep `useRiskFeed` in step with the native records (call once, in the app). */
export function useRiskReader() {
  const repoId = useSpectra((s) => s.repoId);
  const guardian = useGuardian((s) => (s.repo === repoId ? s.snapshot : null));
  useEffect(() => {
    useRiskFeed.setState({ repo: repoId, ...EMPTY });
    if (!repoId) return;
    let live = true;
    let latest = 0;
    let again: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      clearTimeout(again);
      const mine = ++latest;
      useRiskFeed.setState({ reading: true });
      const now = () => live && mine === latest;
      // What was known stays on screen, and it says that it may be old.
      const failed = (scans: readonly Scan[]) => {
        if (!now()) return;
        useRiskFeed.setState((s) => ({ scans: overlay(s.scans ?? [], scans), reading: false, failed: true }));
        again = setTimeout(read, RETRY_MS);
      };
      bridge.readFindings(repoId).then(
        (known) => {
          if (now()) useRiskFeed.setState({ lost: !!known?.lost });
          if (known?.error) failed(known.scans);
          else if (now()) useRiskFeed.setState({ scans: known?.scans ?? null, reading: false, failed: false });
        },
        () => failed([]),
      );
    };
    reread = read;
    read();
    // The native side has recorded the scan before it says that the check ended. One that failed may have no report.
    const off = bridge.onCheckEnded((e) => e.repoId === repoId && read());
    return () => {
      live = false;
      reread = null;
      clearTimeout(again);
      off();
    };
  }, [repoId]);
  useEffect(() => {
    // Without Guardian's report, what was held stays listed: it is not known to be released.
    if (!repoId || !guardian || bridge.kind !== 'tauri') return;
    // Read again with every report: one may be released and another held between two of them.
    if (!guardian.heldTalks) return useRiskFeed.setState({ talks: [], talksFailed: false });
    let live = true;
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke<TalkInfo[]>('relay_talks', { repoId }))
      .then((talks) => live && useRiskFeed.setState({ talks, talksFailed: false }))
      .catch(() => live && useRiskFeed.setState({ talksFailed: true }));
    return () => {
      live = false;
    };
  }, [repoId, guardian]);
}

let reread: (() => void) | null = null;
/** The person says that the scans whose findings were lost have been run again. */
export async function acceptLost(repoId: string) {
  await bridge.acceptLostFindings(repoId);
  reread?.();
}

/** The risks at a place on the map, and what it is called. */
export interface RisksAt {
  ids: readonly string[];
  name: string;
}

/** The list of risks beside the map (ui/Risks.tsx), and where locating them has got to. */
interface RiskList {
  open: boolean;
  /** Only these, chosen on the map. */
  only: RisksAt | null;
  level: Level | null;
  current: string | null;
}
export const useRiskList = create<RiskList>(() => ({ open: false, only: null, level: null, current: null }));
useSpectra.subscribe((s, p) => {
  if (s.repoId !== p.repoId) useRiskList.setState({ open: false, only: null, level: null, current: null });
});

/** Show the map, where another page is over it. Replay has it in both layouts, and leaving would lose the place. */
export function toMap() {
  const shell = useShell.getState();
  if (!mapBeside() && shell.workspace !== 'replay') shell.go('explorer');
}

/** Bring the map to the file a risk is in, opening the folders on the way. False when no file is known. */
export function showRisk(i: Incident, path = filesOf(i)[0]): boolean {
  const s = useSpectra.getState();
  useRiskList.setState({ current: i.id });
  if (path === undefined || !s.model) return false;
  toMap();
  s.focusNode(nodeAt(s.model, path), { quiet: true });
  return true;
}

/** The worst risk, or the one before or after the one last shown. Those without a file are passed over. */
export function locate(risks: readonly Incident[], to: 'worst' | 1 | -1): Incident | null {
  const list = risks.filter((r) => filesOf(r).length).sort(byWorst);
  if (!list.length) return null;
  const at = list.findIndex((r) => r.id === useRiskList.getState().current);
  const i = to === 'worst' ? 0 : at < 0 ? (to === 1 ? 0 : list.length - 1) : (at + to + list.length) % list.length;
  showRisk(list[i]);
  return list[i];
}
