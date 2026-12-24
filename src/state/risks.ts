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
  /** The saved findings could not be read: how many are open is not known. */
  failed: boolean;
  talks: readonly TalkInfo[];
}
const EMPTY: Omit<RiskFeed, 'repo'> = { scans: null, failed: false, talks: [] };
export const useRiskFeed = create<RiskFeed>(() => ({ repo: null, ...EMPTY }));

/** Keep `useRiskFeed` in step with the native records (call once, in the app). */
export function useRiskReader() {
  const repoId = useSpectra((s) => s.repoId);
  const held = useGuardian((s) => (s.repo === repoId ? (s.snapshot?.heldTalks ?? 0) : 0));
  useEffect(() => {
    useRiskFeed.setState({ repo: repoId, ...EMPTY });
    if (!repoId) return;
    let live = true;
    let latest = 0;
    const read = () => {
      const mine = ++latest;
      const now = () => live && mine === latest;
      bridge.readFindings(repoId).then(
        (scans) => now() && useRiskFeed.setState({ scans, failed: false }),
        // What was known stays on screen, and it says that it may be old.
        () => now() && useRiskFeed.setState({ failed: true }),
      );
    };
    read();
    // The native side has recorded the scan before it says that the check ended.
    const off = bridge.onCheckEnded((e) => e.repoId === repoId && e.scanner && read());
    return () => {
      live = false;
      off();
    };
  }, [repoId]);
  useEffect(() => {
    if (!repoId || !held || bridge.kind !== 'tauri') return useRiskFeed.setState({ talks: [] });
    let live = true;
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke<TalkInfo[]>('relay_talks', { repoId }))
      .then((talks) => live && useRiskFeed.setState({ talks }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [repoId, held]);
}

/** The list of risks beside the map (ui/Risks.tsx), and where locating them has got to. */
interface RiskList {
  open: boolean;
  /** Only these, chosen on the map: their ids and what they are called. */
  only: { ids: readonly string[]; name: string } | null;
  level: Level | null;
  current: string | null;
}
export const useRiskList = create<RiskList>(() => ({ open: false, only: null, level: null, current: null }));
useSpectra.subscribe((s, p) => {
  if (s.repoId !== p.repoId) useRiskList.setState({ open: false, only: null, level: null, current: null });
});

/** Bring the map to the file a risk is in, opening the folders on the way. False when no file is known. */
export function showRisk(i: Incident): boolean {
  const s = useSpectra.getState();
  const path = filesOf(i)[0];
  useRiskList.setState({ current: i.id });
  if (path === undefined || !s.model) return false;
  if (!mapBeside()) useShell.getState().go('explorer');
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
