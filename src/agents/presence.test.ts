import { describe, expect, it } from 'vitest';
import { Conversation } from './conversation';
import { MAX_SPHERES, exchanges, presences, sessionState, stateText, trailOf } from './presence';

const byPath = new Map([
  ['', 0],
  ['src', 1],
  ['src/a.ts', 2],
  ['b.ts', 3],
]);
function session(agent: 'claude-code' | 'codex', run: number, path: string | null, at = 1) {
  const c = new Conversation();
  c.prompt(run, 'r', agent, 'go', at);
  if (path)
    c.apply({
      runId: run,
      repoId: 'r',
      relPath: path,
      event: { agent, receivedAt: at, kind: { type: 'fileTouched', op: 'edit', path } },
    } as never);
  return c;
}

describe('agent places in the 3D view', () => {
  it('rests at the last observed file and stays after the run ends', () => {
    const c = session('claude-code', 1, 'src/a.ts');
    expect(presences([['r/CL-01', c]], 'r', byPath)).toEqual([
      { key: 'r/CL-01', id: 'CL-01', agent: 'claude-code', slot: 1, node: 2, working: true, state: 'working' },
    ]);
    c.end({ runId: 1, repoId: 'r', agent: 'claude-code', ok: true, detail: null }, false);
    expect(presences([['r/CL-01', c]], 'r', byPath)[0]).toMatchObject({ node: 2, working: false });
  });
  it('draws nothing for a session that touched no file, or another repository', () => {
    expect(presences([['r/CL-01', session('claude-code', 1, null)]], 'r', byPath)).toEqual([]);
    expect(presences([['other/CL-01', session('claude-code', 1, 'b.ts')]], 'r', byPath)).toEqual([]);
    expect(presences([['r/CL-01', session('claude-code', 1, 'b.ts')]], null, byPath)).toEqual([]);
  });
  it('uses the nearest folder for a file that is not in the scene', () => {
    expect(presences([['r/CX-01', session('codex', 1, 'src/gone/x.ts')]], 'r', byPath)[0].node).toBe(1);
  });
  it('is bounded, with working sessions first', () => {
    const many = Array.from({ length: 40 }, (_, i): [string, Conversation] => {
      const c = session('codex', i + 1, 'b.ts', i);
      if (i !== 3) c.end({ runId: i + 1, repoId: 'r', agent: 'codex', ok: true, detail: null }, false);
      return [`r/CX-${String(i + 1).padStart(2, '0')}`, c];
    });
    const list = presences(many, 'r', byPath);
    expect(list).toHaveLength(MAX_SPHERES);
    expect(list[0].id).toBe('CX-04');
  });
});

describe('what Guardian says about a session', () => {
  const held = { quarantined: new Set(['CL-01']), stopped: true };
  it('comes before what the session last did, but never hides that it still runs', () => {
    expect(sessionState('CL-01', false, held)).toBe('quarantined');
    expect(sessionState('CX-01', false, held)).toBe('stopped');
    expect(sessionState('CX-01', true, held)).toBe('working');
    expect(stateText({ state: 'quarantined', working: true })).toBe('quarantined, still running');
  });
  it('puts a quarantined session first', () => {
    const list = presences(
      [
        ['r/CX-01', session('codex', 2, 'b.ts', 9)],
        ['r/CL-01', session('claude-code', 1, 'b.ts', 1)],
      ],
      'r',
      byPath,
      held,
    );
    expect(list.map((p) => [p.id, p.state])).toEqual([
      ['CL-01', 'quarantined'],
      ['CX-01', 'working'],
    ]);
  });
});

describe('trails', () => {
  const touch = (c: Conversation, run: number, path: string) =>
    c.apply({
      runId: run,
      repoId: 'r',
      relPath: path,
      event: { agent: 'codex', receivedAt: 1, kind: { type: 'fileTouched', op: 'edit', path } },
    } as never);
  it('follow the latest run through each file once, at its last visit', () => {
    const c = session('codex', 1, 'src/a.ts');
    c.prompt(2, 'r', 'codex', 'again', 2);
    for (const p of ['b.ts', 'src/a.ts', 'gone.ts', 'b.ts']) touch(c, 2, p);
    expect(trailOf(c, byPath)).toEqual([2, 3]);
    expect(trailOf(c, byPath, 1)).toEqual([3]);
  });
});

describe('exchanges between agents', () => {
  const talk = (state: 'active' | 'held' | 'ended', from?: string, to?: string) => ({
    members: ['CL-01', 'CX-01'],
    state,
    log: from ? [{ run: 1, from, to: to!, findings: [], chosen: false }] : [],
  });
  it('show the latest turn of open conversations only', () => {
    expect(exchanges([talk('active', 'CX-01', 'CL-01')], [], [])).toEqual([
      { from: 'CX-01', to: 'CL-01', held: false },
    ]);
    expect(exchanges([talk('active')], [], [])).toEqual([{ from: 'CL-01', to: 'CX-01', held: false }]);
    expect(exchanges([talk('ended', 'CX-01', 'CL-01')], [], [])).toEqual([]);
    expect(exchanges([talk('active'), talk('held')], [], [])).toEqual([{ from: 'CL-01', to: 'CX-01', held: true }]);
  });
  it('leave out the developer, who has no place on the map', () => {
    expect(exchanges([talk('active', 'You (the developer)', 'CL-01')], [], [])).toEqual([]);
  });
  it('include a run started from another session’s reply', () => {
    const from = session('claude-code', 7, 'b.ts');
    const active = [[8, { session: { provider: 'codex', slot: 2 }, parent: 7 }]] as const;
    expect(exchanges([], active, [['r/CL-01', from]])).toEqual([{ from: 'CL-01', to: 'CX-02', held: false }]);
    expect(exchanges([], active, [])).toEqual([]);
  });
});
