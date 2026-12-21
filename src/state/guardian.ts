import { create } from 'zustand';

/**
 * Guardian's real state for the spatial view, from the same native report the
 * Guardian section shows (`guardian_control` with action "status"). Nothing
 * here is simulated: with no report (web build, or the request failed) the
 * sphere is not drawn at all.
 */
export interface GuardianSnapshot {
  paused: boolean;
  monitored: boolean;
  active: unknown[];
  incidents: unknown[];
  /** Agent conversations Guardian held for review (see agents/talks.ts). */
  heldTalks?: number;
}

/**
 * idle: Guardian is enforcing policy but no managed agent is running.
 * monitoring: managed agent runs are under Guardian's control right now.
 * attention: a quarantine, worktree stop or held agent conversation needs the developer.
 */
export type GuardianLevel = 'idle' | 'monitoring' | 'attention';

export function level(s: GuardianSnapshot): GuardianLevel {
  if (s.incidents.length > 0 || s.paused || (s.heldTalks ?? 0) > 0) return 'attention';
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
  /** Set when the sphere is clicked; the Guardian section opens and clears it. */
  reveal: boolean;
  set(repo: string, snapshot: GuardianSnapshot | null): void;
  open(): void;
  revealed(): void;
}

export const useGuardian = create<GuardianState>((set) => ({
  repo: null,
  snapshot: null,
  reveal: false,
  set: (repo, snapshot) => set({ repo, snapshot }),
  open: () => set({ reveal: true }),
  revealed: () => set({ reveal: false }),
}));
