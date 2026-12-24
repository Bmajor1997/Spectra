import { describe, expect, it } from 'vitest';
import type { Card } from './assignments';
import { by_assignment } from './grouping';
import { group_presences, type Presence } from './presence';

const card = (id: number, title: string, slots: number[], over: Partial<Card> = {}) =>
  ({
    id,
    title,
    column: 'active',
    updatedMs: id,
    participants: slots.map((slot) => ({ provider: 'codex', slot })),
    ...over,
  }) as Card;
const who = (slot: number) => ({ agent: 'codex' as const, slot });

describe('agents past six', () => {
  it('are grouped by assignment, keeping their order, with the unassigned last', () => {
    const groups = by_assignment([who(9), who(1), who(3), who(2)], [card(1, 'Cache', [1, 2]), card(2, 'Docs', [3])]);
    expect(groups.map((g) => [g.label, g.sessions.map((s) => s.slot)])).toEqual([
      ['Cache', [1, 2]],
      ['Docs', [3]],
      ['No assignment', [9]],
    ]);
  });

  it('belong to the active assignment, and to none that is over', () => {
    const items = [
      card(1, 'Active', [1]),
      card(2, 'Planned', [1], { column: 'planned' }),
      card(3, 'Over', [2], { column: 'verified' }),
    ];
    expect(by_assignment([who(1), who(2)], items).map((g) => g.label)).toEqual(['Active', 'No assignment']);
  });

  it('share one mark at the same star, and only past six', () => {
    const at = (slot: number, node: number): Presence => ({
      key: `r/CX-0${slot}`,
      id: `CX-0${slot}`,
      agent: 'codex',
      slot,
      node,
      working: false,
      state: 'idle',
      note: '',
    });
    const six = [1, 2, 3, 4, 5, 6].map((s) => at(s, 1));
    expect(group_presences(six)).toHaveLength(6);
    const seven = group_presences([...six, at(7, 2)]);
    expect(seven.map((m) => [m.id, m.others.length])).toEqual([
      ['CX-01', 5],
      ['CX-07', 0],
    ]);
  });
});
