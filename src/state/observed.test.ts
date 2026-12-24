import { describe, expect, it } from 'vitest';
import { outside_agents } from './observed';

describe('agents started outside Spectra', () => {
  it('counts those of this repository that are still there', () => {
    const now = 10_000_000;
    const s = (over: object) =>
      ({ agent: 'codex', sessionId: 'x', repoId: 'r', state: 'idle', lastAt: now, ...over }) as Parameters<
        typeof outside_agents
      >[0][number];
    const list = outside_agents(
      [
        s({}),
        s({ state: 'working' }),
        s({ agent: 'claude-code', state: 'ended' }),
        s({ repoId: 'other' }),
        s({ lastAt: now - 31 * 60_000 }),
      ],
      'r',
      now,
    );
    expect(list).toEqual([{ agent: 'codex', sessions: 2, working: 1 }]);
  });
});
