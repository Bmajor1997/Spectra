import { describe, expect, it } from 'vitest';
import {
  actions,
  didWork,
  levelFacts,
  inColumn,
  parseParticipants,
  parseScope,
  progress,
  verification,
  type Card,
} from './assignments';

const card = (over: Partial<Card> = {}): Card => ({
  id: 1,
  title: 'Fix parser',
  objective: 'x',
  participants: [{ provider: 'codex', slot: 1 }],
  scope: ['src'],
  level: 'supervised',
  dependsOn: [],
  priority: 'normal',
  status: 'planned',
  owner: 'You',
  createdMs: 1,
  updatedMs: 1,
  completedMs: null,
  runs: [],
  history: [],
  column: 'planned',
  blockedBy: [],
  verifiedBy: null,
  ...over,
});
const run = (over: Partial<Card['runs'][number]>): Card['runs'][number] => ({
  run: 1,
  launch: 1,
  who: { provider: 'codex', slot: 1 },
  role: 'work',
  startedMs: 1,
  endedMs: 2,
  outcome: 'succeeded',
  outsideScope: [],
  ...over,
});

describe('assignment board', () => {
  it('parses sessions and rejects anything else', () => {
    expect(parseParticipants('CX-01, cl-2')).toEqual([
      { provider: 'codex', slot: 1 },
      { provider: 'claude-code', slot: 2 },
    ]);
    expect(parseParticipants('CX-1 CX-01')).toMatch(/twice/);
    expect(parseParticipants('GPT-1')).toMatch(/Not a session/);
    expect(parseParticipants('CX-0')).toMatch(/Not a session/);
    expect(parseParticipants('')).toMatch(/at least one/);
  });

  it('keeps scope inside the repository', () => {
    expect(parseScope('src/a\n src\\b ,src/a')).toEqual(['src/a', 'src/b']);
    expect(parseScope('../x')).toMatch(/inside/);
    expect(parseScope('/etc')).toMatch(/inside/);
    expect(parseScope('C:/x')).toMatch(/inside/);
    expect(parseScope(' ')).toMatch(/at least one/);
  });

  it('orders a column by priority, then most recent', () => {
    const items = [
      card({ id: 1, priority: 'low', updatedMs: 9 }),
      card({ id: 2, priority: 'urgent', updatedMs: 1 }),
      card({ id: 3, priority: 'low', updatedMs: 10 }),
      card({ id: 4, column: 'active' }),
    ];
    expect(inColumn(items, 'planned').map((c) => c.id)).toEqual([2, 3, 1]);
  });

  it('offers only changes that fit the state', () => {
    expect(actions(card()).map((a) => a.action)).toEqual(['start', 'cancel']);
    expect(actions(card({ blockedBy: [2] })).map((a) => a.action)).toEqual(['cancel']);
    const active = card({ status: 'active', runs: [run({ outcome: null })] });
    expect(actions(active).map((a) => a.action)).toEqual(['pause', 'cancel']);
    expect(actions(card({ status: 'verified' })).map((a) => a.action)).toEqual(['reopen']);
  });

  it('counts only an independent verification after completion', () => {
    const done = card({ status: 'completed', completedMs: 10 });
    expect(verification({ ...done, runs: [run({ role: 'verify', startedMs: 11 })] })).toBeUndefined();
    const other = { provider: 'claude-code' as const, slot: 1 };
    expect(
      verification({
        ...done,
        runs: [run({ role: 'verify', who: other, startedMs: 9 })],
      }),
    ).toBeUndefined();
    expect(
      verification({
        ...done,
        runs: [run({ role: 'verify', who: other, startedMs: 11, outcome: 'failed' })],
      }),
    ).toBeUndefined();
    const ok = run({ run: 5, role: 'verify', who: other, startedMs: 11 });
    expect(verification({ ...done, runs: [ok] })?.run).toBe(5);
    expect(actions({ ...done, runs: [ok] }).map((a) => a.action)).toContain('verify');
    // A session removed from the participants after doing the work still cannot verify it.
    const exWorker = { provider: 'codex' as const, slot: 2 };
    const removed = { ...done, workers: [exWorker], runs: [run({ role: 'verify', who: exWorker, startedMs: 11 })] };
    expect(verification(removed)).toBeUndefined();
    expect(didWork(removed, exWorker)).toBe(true);
    expect(didWork(removed, other)).toBe(false);
  });

  it('summarizes progress and out-of-scope files', () => {
    const c = card({
      runs: [
        run({ outsideScope: ['README.md'] }),
        run({ run: 2, outcome: 'interrupted', outsideScope: ['README.md'] }),
        run({ run: 3, outcome: null }),
      ],
    });
    expect(progress(c)).toEqual({
      running: 1,
      succeeded: 1,
      failed: 1,
      outside: ['README.md'],
    });
  });

  it('states execution and communication rules separately', () => {
    const base = {
      supported: true,
      summary: '',
      readOnly: false,
      isolatedOnly: false,
      handoffs: true,
      conversations: false,
      unavailable: null,
    };
    const observer = levelFacts({ ...base, level: 'observer', readOnly: true, handoffs: false });
    expect(observer.execution).toMatch(/Read-only/);
    expect(observer.communication).toBe('No agent-to-agent communication.');
    expect(levelFacts({ ...base, level: 'controlled', isolatedOnly: true }).execution).toMatch(/offline profile/);
    expect(levelFacts({ ...base, level: 'collaborative', conversations: true }).communication).toMatch(
      /conversations between participants/,
    );
  });
});
