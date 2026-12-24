import type { AgentKind } from '../bridge';
import type { Card } from './assignments';

/** Up to this many sessions are shown one by one; more are grouped by what they work on. */
export const GROUP_PAST = 6;

interface Who {
  agent: AgentKind;
  slot: number;
}
export interface Group<T> {
  /** The assignment, or null for the sessions that have none. */
  id: number | null;
  label: string;
  sessions: T[];
}

const OPEN = new Set<Card['column']>(['active', 'blocked', 'paused', 'planned', 'completed']);

/** The assignment a session works on: an active one first, then the one that changed last. */
export function assignment_of(items: readonly Card[], who: Who): Card | undefined {
  return items
    .filter((c) => OPEN.has(c.column) && c.participants.some((p) => p.provider === who.agent && p.slot === who.slot))
    .sort((a, b) => +(b.column === 'active') - +(a.column === 'active') || b.updatedMs - a.updatedMs)[0];
}

/** Sessions by assignment, in the order given; those without one come last. */
export function by_assignment<T extends Who>(sessions: readonly T[], items: readonly Card[]): Group<T>[] {
  const groups = new Map<number | null, Group<T>>();
  for (const s of sessions) {
    const card = assignment_of(items, s);
    const id = card?.id ?? null;
    const group = groups.get(id) ?? { id, label: card?.title ?? 'No assignment', sessions: [] };
    group.sessions.push(s);
    groups.set(id, group);
  }
  return [...groups.values()].sort((a, b) => +(a.id === null) - +(b.id === null));
}
