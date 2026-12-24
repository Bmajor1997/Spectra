import type { SessionState } from '../../agents/presence';
import type { GuardianLevel } from '../../state/guardian';
import { palette } from '../../theme';

/** Small signs at a core's edge: the state without colour and without motion. Numbers are the shader's. */
export const BADGE = {
  none: 0,
  waiting: 1,
  talking: 2,
  alert: 3,
  pause: 4,
  done: 5,
  failed: 6,
  stop: 7,
  held: 8,
  unknown: 9,
  back: 10,
} as const;

/** What surrounds the shell. Numbers are the shader's. */
export const RING = { none: 0, containment: 2, guard: 3, alert: 4, broken: 5, alarm: 6 } as const;

/** How one state is drawn. Nothing here depends on the clock: motion only follows `pulses`. */
export interface Look {
  /** How much light it gives, 0 to 1: at none it is a dark disc with an edge. */
  energy: number;
  /** Its colour, from 0 (grey) to 1. An agent keeps enough of it to be told apart in every state. */
  colour: number;
  ring: (typeof RING)[keyof typeof RING];
  ringOpacity: number;
  /** A slow swell of the light. `together`: in step with the agent it talks to. */
  pulses: 'no' | 'slow' | 'together';
  badge: (typeof BADGE)[keyof typeof BADGE];
  tone: string;
  /** It may travel, and leave a trail. */
  moves: boolean;
}

const calm: Look = {
  energy: 0.6,
  colour: 1,
  ring: RING.none,
  ringOpacity: 1,
  pulses: 'no',
  badge: BADGE.none,
  tone: palette.human,
  moves: true,
};

export const AGENT_LOOK: Record<SessionState, Look> = {
  working: { ...calm, energy: 1 },
  idle: calm,
  waiting: { ...calm, energy: 0.65, pulses: 'slow', badge: BADGE.waiting },
  communicating: { ...calm, energy: 0.9, pulses: 'together', badge: BADGE.talking },
  blocked: { ...calm, energy: 0.4, badge: BADGE.alert, tone: palette.warning, moves: false },
  paused: { ...calm, energy: 0.25, colour: 0.7, badge: BADGE.pause, moves: false },
  completed: { ...calm, energy: 0.75, badge: BADGE.done, tone: palette.verified },
  failed: { ...calm, energy: 0.3, colour: 0.8, badge: BADGE.failed, tone: palette.error },
  stopped: { ...calm, energy: 0, colour: 0.6, badge: BADGE.stop, moves: false },
  quarantined: { ...calm, energy: 0.3, ring: RING.containment, badge: BADGE.held, moves: false },
  unknown: { ...calm, energy: 0, colour: 0.4, ring: RING.broken, ringOpacity: 0.6, badge: BADGE.unknown, moves: false },
};

const guard: Look = { ...calm, energy: 0.5, colour: 1, ring: RING.guard, ringOpacity: 0.45, moves: false };
const warns = { ring: RING.alert, ringOpacity: 1, energy: 0.7 } as const;

/** Only a Guardian that supervises pulses; only one whose report was read has whole rings. */
export const GUARDIAN_LOOK: Record<GuardianLevel, Look> = {
  ready: guard,
  monitoring: { ...guard, energy: 0.65, ringOpacity: 0.6, pulses: 'slow' },
  approval: { ...guard, ringOpacity: 0.7, badge: BADGE.waiting },
  halted: { ...guard, ringOpacity: 0.8, badge: BADGE.stop, tone: palette.warning },
  warning: { ...guard, ...warns, badge: BADGE.alert, tone: palette.warning },
  critical: { ...guard, ...warns, ring: RING.alarm, badge: BADGE.alert, tone: palette.error },
  containing: { ...guard, ...warns, pulses: 'slow', badge: BADGE.stop, tone: palette.error },
  contained: { ...guard, ...warns, badge: BADGE.held, tone: palette.warning },
  investigating: { ...guard, ringOpacity: 1, badge: BADGE.held, tone: palette.human },
  recovering: { ...guard, ringOpacity: 0.8, pulses: 'slow', badge: BADGE.back },
  recovered: { ...guard, ringOpacity: 0.7, badge: BADGE.done, tone: palette.verified },
  failure: { ...guard, ring: RING.broken, ringOpacity: 1, energy: 0.2, badge: BADGE.failed, tone: palette.error },
  unavailable: { ...guard, ring: RING.broken, ringOpacity: 0.5, energy: 0, colour: 0.4, badge: BADGE.unknown },
};

/** How much fine structure there is room for at this size on screen, 0 to 1. */
export const detail = (r: number, [from, to]: readonly [number, number]) =>
  Math.min(1, Math.max(0, (r - from) / (to - from)));
