import { describe, expect, it } from 'vitest';
import { Conversation } from './conversation';
import {
  CLEAR,
  COMPLETED_MS,
  MAX_SPHERES,
  NO_FACTS,
  group_summary,
  exchanges,
  group_presences,
  new_meetings,
  past_presences,
  presences,
  session_view,
  state_text,
  recent_files,
  visited_files,
  type Facts,
  type SessionState,
} from './presence';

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
      {
        key: 'r/CL-01',
        id: 'CL-01',
        agent: 'claude-code',
        slot: 1,
        node: 2,
        working: true,
        state: 'working',
        note: '',
      },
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

const facts = (over: Partial<Facts> = {}): Facts => ({ ...NO_FACTS, now: 1_000_000, ...over });
const ended = (ok: boolean, stopped = false, detail: string | null = null) => {
  const c = session('codex', 1, 'b.ts');
  c.end({ runId: 1, repoId: 'r', agent: 'codex', ok, detail }, stopped);
  return c;
};
const state = (c: Conversation, f: Facts, id = 'CX-01') => session_view(id, c, f).state;
const carried = { from: 'CL-01', to: 'CX-01', message: 'm' };

describe('the state of a session', () => {
  const held = { ...CLEAR, quarantined: new Map([['CL-01', 'wrote outside its worktree']]), stopped: true };
  it('comes from the record of its own runs', () => {
    expect(state(session('codex', 1, 'b.ts'), facts())).toBe('working');
    expect(state(ended(false, true), facts())).toBe('stopped');
    expect(session_view('CX-01', ended(false, false, 'exit 1\nmore'), facts())).toEqual({
      state: 'failed',
      note: expect.stringMatching(/^(?!.*more).*exit 1/),
    });
  });
  it('is completed for a moment after a good run, then idle', () => {
    const c = ended(true);
    const at = [...c.runs.values()][0].endedAt!;
    expect(state(c, facts({ now: at + 1 }))).toBe('completed');
    expect(state(c, facts({ now: at + COMPLETED_MS }))).toBe('idle');
  });
  it('is not completed after a run that was refused some actions', () => {
    const c = session('codex', 1, 'b.ts');
    c.end({ runId: 1, repoId: 'r', agent: 'codex', ok: true, refused: true, detail: null });
    const at = [...c.runs.values()][0].endedAt!;
    expect(session_view('CX-01', c, facts({ now: at + 1 }))).toEqual({
      state: 'failed',
      note: 'its last run was refused some actions',
    });
  });
  it('waits while it asks for permission, and works again once it goes on', () => {
    const c = session('codex', 1, 'b.ts');
    const event = (kind: object) =>
      c.apply({ runId: 1, repoId: 'r', relPath: 'b.ts', event: { agent: 'codex', receivedAt: 2, kind } } as never);
    event({ type: 'permissionRequested', summary: 'npm install' });
    expect(session_view('CX-01', c, facts())).toEqual({ state: 'waiting', note: 'for permission: npm install' });
    event({ type: 'fileTouched', op: 'edit', path: 'b.ts' });
    expect(state(c, facts())).toBe('working');
  });
  it('comes first from Guardian, and never hides that it still runs', () => {
    const working = session('codex', 1, 'b.ts');
    expect(state(ended(true), facts({ standing: held }), 'CL-01')).toBe('quarantined');
    expect(session_view('CL-01', working, facts({ standing: held })).note).toMatch(/still running/);
    expect(state(ended(true), facts({ standing: held }))).toBe('stopped');
    expect(state(working, facts({ standing: held }))).toBe('working');
    expect(state(ended(true), facts({ standing: { ...CLEAR, paused: true } }))).toBe('paused');
    expect(state_text({ state: 'quarantined', working: true })).toBe('quarantined, still running');
  });
  it('is unknown, and not idle, when Guardian cannot be read', () => {
    expect(state(ended(true), facts({ standing: { ...CLEAR, unknown: true } }))).toBe('unknown');
  });
  it('communicates only while a message was just carried, and is blocked while one is held', () => {
    const x = { ...carried, held: false, talk: true, run: 1 };
    expect(state(ended(true), facts({ exchanges: [x], meetings: [carried] }))).toBe('communicating');
    expect(state(ended(true), facts({ exchanges: [x] }), 'CL-01')).toBe('waiting');
    const both = facts({ exchanges: [{ ...x, held: true }], meetings: [carried] });
    expect(state(ended(true), both)).toBe('blocked');
    expect(state(ended(true), both, 'CX-02')).not.toBe('blocked');
  });
  it('puts a quarantined session first', () => {
    const list = presences(
      [
        ['r/CX-01', session('codex', 2, 'b.ts', 9)],
        ['r/CL-01', session('claude-code', 1, 'b.ts', 1)],
      ],
      'r',
      byPath,
      facts({ standing: held }),
    );
    expect(list.map((p) => [p.id, p.state])).toEqual([
      ['CL-01', 'quarantined'],
      ['CX-01', 'working'],
    ]);
  });
});

describe('a shared core', () => {
  const at = (id: string, state: SessionState) => ({
    ...past_presences([{ id, path: 'b.ts', state, note: '' }], 'r', byPath)[0],
  });
  it('says who it stands for and never hides a session that needs attention', () => {
    const list = [
      at('CL-01', 'working'),
      at('CL-02', 'idle'),
      at('CX-01', 'idle'),
      at('CX-02', 'quarantined'),
      at('CX-03', 'failed'),
      at('CX-04', 'stopped'),
      at('CX-05', 'stopped'),
      at('CX-06', 'unknown'),
      at('CX-07', 'blocked'),
    ];
    const got = group_presences(list);
    expect(got.map((m) => [m.id, m.others.map((o) => o.id)])).toEqual([
      ['CL-01', ['CL-02', 'CX-01']],
      ['CX-02', []],
      ['CX-03', []],
      ['CX-04', ['CX-05']],
      ['CX-06', []],
      ['CX-07', []],
    ]);
    expect(group_summary(got[0])).toBe('CL ×2 · CX ×1');
  });
});

describe('agents in Replay', () => {
  it('stand where the record last has them, and nowhere if it names no file', () => {
    const list = [
      { id: 'CL-01', path: 'src/a.ts', state: 'completed' as const, note: 'n' },
      { id: 'CX-01', path: null, state: 'working' as const, note: '' },
    ];
    expect(past_presences(list, 'r', byPath)).toEqual([
      {
        key: 'r/CL-01',
        id: 'CL-01',
        agent: 'claude-code',
        slot: 1,
        node: 2,
        working: false,
        state: 'completed',
        note: 'n',
      },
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
    expect(recent_files(c, byPath)).toEqual([2, 3]);
    expect(recent_files(c, byPath, 1)).toEqual([3]);
  });
  it('give a core every file since it last looked, in order, once', () => {
    const c = session('codex', 1, 'src/a.ts');
    const { last } = visited_files(c.entries, byPath, 0);
    expect(visited_files(c.entries, byPath, last)).toEqual({ nodes: [], last });
    for (const p of ['b.ts', 'b.ts', 'gone.ts', 'src/a.ts']) touch(c, 1, p);
    const next = visited_files(c.entries, byPath, last);
    expect(next.nodes).toEqual([3, 2]);
    expect(visited_files(c.entries, byPath, next.last).nodes).toEqual([]);
    // What you saved yourself is not where the agent went.
    c.note('human', 'file', 'saved b.ts', 'b.ts');
    expect(visited_files(c.entries, byPath, next.last).nodes).toEqual([]);
  });
});

describe('a shared core', () => {
  it('leaves an agent that nobody joined at its own file', () => {
    const at = (id: string, state: 'idle' | 'failed', path: string) =>
      past_presences([{ id, path, state, note: '' }], 'r', new Map([['b.ts', 3], ['c.ts', 4], ['d.ts', 5]]))[0];
    const others = [1, 2, 3, 4, 5].map((n) => at(`CX-0${n}`, 'failed', 'b.ts'));
    const folder = () => 9;
    const alone = group_presences([...others, at('CL-01', 'idle', 'c.ts')].concat(at('CX-06', 'failed', 'b.ts')), folder);
    expect(alone.find((m) => m.id === 'CL-01')).toMatchObject({ node: 4, others: [] });
    const two = group_presences([...others, at('CL-01', 'idle', 'c.ts'), at('CL-02', 'idle', 'd.ts')], folder);
    expect(two.find((m) => m.id === 'CL-01')).toMatchObject({ node: 9, others: [{ id: 'CL-02' }] });
  });
});

describe('a recorded moment', () => {
  it('keeps quarantined agents when there are too many, and gives no room to those without a place', () => {
    const one = (id: string, state: 'idle' | 'quarantined', path: string | null) => ({ id, path, state, note: '' });
    const list = Array.from({ length: 40 }, (_, i) => one(`CL-${String(i + 1).padStart(2, '0')}`, 'idle', i < 9 ? null : 'b.ts'));
    const shown = past_presences([...list, one('CX-01', 'quarantined', 'b.ts')], 'r', new Map([['b.ts', 3]]));
    expect(shown).toHaveLength(24);
    expect(shown[0].id).toBe('CX-01');
  });
});

describe('exchanges between agents', () => {
  const talk = (state: 'active' | 'held' | 'ended', from?: string, to?: string) => ({
    id: 3,
    members: ['CL-01', 'CX-01'],
    state,
    log: from ? [{ run: 1, from, to: to!, findings: [], chosen: false }] : [],
  });
  const turn = { from: 'CX-01', to: 'CL-01', talk: true, message: 'talk 3/1', run: 1 };
  it('show the latest turn of open conversations only', () => {
    expect(exchanges([talk('active', 'CX-01', 'CL-01')], [], [])).toEqual([{ ...turn, held: false }]);
    expect(exchanges([talk('held', 'CX-01', 'CL-01')], [], [])).toEqual([
      { ...turn, from: 'CL-01', to: 'CX-01', held: true },
    ]);
    expect(exchanges([talk('ended', 'CX-01', 'CL-01')], [], [])).toEqual([]);
    // Nothing was carried before the first turn.
    expect(exchanges([talk('active')], [], [])).toEqual([]);
  });
  it('bring two agents together once for each message, and never for a held or an old one', () => {
    const now = [{ ...turn, held: false }];
    expect(new_meetings(null, now)).toEqual([]);
    // The first message to an agent: looking starts because of it.
    expect(new_meetings(null, now, (run) => run === 1)).toHaveLength(1);
    expect(new_meetings(new Set(), now)).toEqual([{ from: 'CX-01', to: 'CL-01', message: 'talk 3/1' }]);
    expect(new_meetings(new Set(['talk 3/1']), now)).toEqual([]);
    expect(new_meetings(new Set(), [{ ...turn, held: true }])).toEqual([]);
  });
  it('leave out the developer, who has no place on the map', () => {
    expect(exchanges([talk('active', 'You (the developer)', 'CL-01')], [], [])).toEqual([]);
    // Its answer is held all the same, and it is the one that is blocked.
    const [x] = exchanges([talk('held', 'You (the developer)', 'CL-01')], [], []);
    expect(x).toMatchObject({ from: 'CL-01', held: true });
    const c = session('claude-code', 7, 'b.ts');
    expect(session_view('CL-01', c, { ...NO_FACTS, exchanges: [x] })).toEqual({
      state: 'blocked',
      note: 'Guardian holds the reply of CL-01 to you',
    });
  });
  it('include a run started from another session’s reply', () => {
    const from = session('claude-code', 7, 'b.ts');
    const active = [[8, { session: { provider: 'codex', slot: 2 }, parent: 7 }]] as const;
    expect(exchanges([], active, [['r/CL-01', from]])).toEqual([
      { from: 'CL-01', to: 'CX-02', held: false, talk: false, message: 'run 8', run: 8 },
    ]);
    expect(exchanges([], active, [])).toEqual([]);
  });
});
