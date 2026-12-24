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

/** How one state is drawn. Nothing here depends on the clock: motion only follows `pulses`. */
export interface Look {
  /** How much light it gives, 0 to 1. It is never quite out: it can always be found. */
  energy: number;
  /** Its colour, from 0 (grey) to 1. An agent keeps enough of it to be told apart in every state. */
  colour: number;
  /** Guardian holds it: its light does not leave it. */
  held: boolean;
  /** A slow swell of the light. `together`: in step with the agent it talks to. */
  pulses: 'no' | 'slow' | 'together';
  badge: (typeof BADGE)[keyof typeof BADGE];
  tone: string;
  /** It may travel, and leave a trail. */
  moves: boolean;
}

const calm: Look = {
  energy: 0.5,
  colour: 1,
  held: false,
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
  stopped: { ...calm, energy: 0.16, colour: 0.6, badge: BADGE.stop, moves: false },
  quarantined: { ...calm, energy: 0.3, held: true, badge: BADGE.held, moves: false },
  unknown: { ...calm, energy: 0.12, colour: 0.3, badge: BADGE.unknown, moves: false },
};

const guard: Look = { ...calm, energy: 0.6, moves: false };
const warns: Look = { ...guard, energy: 0.8, badge: BADGE.alert, tone: palette.warning };

/** Only a Guardian that supervises pulses. One whose report was not read is nearly dark, and says so. */
export const GUARDIAN_LOOK: Record<GuardianLevel, Look> = {
  ready: guard,
  monitoring: { ...guard, energy: 0.72, pulses: 'slow' },
  approval: { ...guard, badge: BADGE.waiting },
  halted: { ...guard, badge: BADGE.stop, tone: palette.warning },
  warning: warns,
  critical: { ...warns, energy: 1, tone: palette.error },
  containing: { ...warns, pulses: 'slow', badge: BADGE.stop, tone: palette.error },
  contained: { ...warns, badge: BADGE.held },
  investigating: { ...guard, badge: BADGE.held, tone: palette.human },
  recovering: { ...guard, pulses: 'slow', badge: BADGE.back },
  recovered: { ...guard, badge: BADGE.done, tone: palette.verified },
  failure: { ...guard, energy: 0.22, badge: BADGE.failed, tone: palette.error },
  unavailable: { ...guard, energy: 0.12, colour: 0.3, badge: BADGE.unknown },
};
