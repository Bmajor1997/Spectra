import { describe, expect, it } from 'vitest';
import { Conversation } from '../agents/conversation';
import type { TalkInfo } from '../agents/talks';
import type { Activity } from './center';
import { changed_by, finding_id, findings_of, incidents_of_entry, is_linked, incident_of_event, incidents_of } from './incidents';

const file = (runId: number, text: string, path: string | null) => ({ kind: 'file', runId, text, path, at: 1, seq: 1 });
const talking = (entries: unknown[], runs: number[]) =>
  Object.assign(Object.create(Conversation.prototype), {
    entries,
    runs: new Map(runs.map((r) => [r, {}])),
  }) as Conversation;
const event = (seq: number, over: Partial<Activity>): Activity => ({
  seq,
  atMs: seq,
  event: 'guardian-denied',
  category: 'Denied',
  severity: 'high',
  outcome: 'denied',
  actor: 'CL-01',
  resource: 'Run 3 · CL-01 session',
  repo: 'r1',
  ...over,
});
const claude = { provider: 'claude-code', slot: 1 };
const base = { repoId: 'r1', talks: [], feed: [], conversations: new Map<string, Conversation>() };

describe('open incidents', () => {
  it('names the files the run reported changing, and not what it read or did before', () => {
    const c = talking(
      [
        file(2, 'edit src/old.ts', 'src/old.ts'),
        file(3, 'read src/a.ts', 'src/a.ts'),
        file(3, 'edit src/b.ts', 'src/b.ts'),
        file(3, 'write src/b.ts', 'src/b.ts'),
        file(3, 'create /etc/x', null),
        { ...file(3, 'edit src/refused.ts', 'src/refused.ts'), ok: false },
      ],
      [2, 3],
    );
    expect(changed_by(c, 3)).toEqual({ inside: ['src/b.ts'], outside: ['/etc/x'], complete: true });
    // A run of an earlier launch, or one whose lines were let go: not known, never none.
    expect(changed_by(c, 99)).toBeNull();
    expect(changed_by(Object.assign(talking([], [3]), { dropped: 1 }), 3)?.complete).toBe(false);
    const [i] = incidents_of({
      ...base,
      report: { active: [], incidents: [[claude, 'why']] },
      feed: [event(1, { event: 'quarantine', severity: 'critical' })],
      conversations: new Map([['r1/CL-01', c]]),
    });
    expect(i).toMatchObject({ id: 'CL-01', run: 3, running: [], changed: ['src/b.ts'], outside: ['/etc/x'] });
  });

  it('says that the files are not known instead of none', () => {
    const [i] = incidents_of({ ...base, report: { active: [], incidents: [[claude, 'why']] } });
    expect(i.changed).toBeNull();
    expect(i.run).toBeNull();
  });

  it('does not blame an earlier run when what was refused never ran', () => {
    const c = talking([file(3, 'edit src/a.ts', 'src/a.ts')], [3]);
    const conversations = new Map([['r1/CL-01', c]]);
    const report = { active: [], incidents: [[claude, 'why']] as [typeof claude, string][] };
    const held = event(1, { event: 'quarantine', severity: 'critical', resource: 'CL-01 session' });
    expect(incidents_of({ ...base, report, conversations, feed: [held] })[0]).toMatchObject({ run: null, changed: [] });
    // Refused after a run that was quarantined: still about that run, until it was released.
    const ran = event(0, { event: 'quarantine', severity: 'critical' });
    expect(incidents_of({ ...base, report, conversations, feed: [ran, held] })[0]).toMatchObject({
      run: 3,
      changed: ['src/a.ts'],
    });
    const freed = { ...event(1, { event: 'release-hold', actor: '' }) };
    const again = { ...held, seq: 2 };
    expect(incidents_of({ ...base, report, conversations, feed: [ran, freed, again] })[0]).toMatchObject({
      run: null,
      changed: [],
    });
    expect(incidents_of({ ...base, report, conversations })[0]).toMatchObject({ run: null, changed: null });
  });

  it('has a quarantined task as a quarantine, with its events', () => {
    const [i] = incidents_of({
      ...base,
      report: { active: [], incidents: [[{ provider: 'claude-cell', slot: 1 }, 'why']] },
      feed: [event(1, { actor: 'Task-01' })],
    });
    expect(i).toMatchObject({ kind: 'quarantine', session: null, changed: null });
    expect(i.events).toHaveLength(1);
  });

  it('puts an agent that still runs first and keeps other agents and repositories out', () => {
    const list = incidents_of({
      ...base,
      report: {
        active: [[7, { session: { provider: 'codex', slot: 1 } }]],
        incidents: [
          [claude, 'a'],
          [{ provider: 'codex', slot: 1 }, 'b'],
        ],
      },
      feed: [
        event(1, { actor: 'CX-01' }),
        event(2, { actor: 'CX-01', repo: 'other' }),
        event(3, {}),
        event(4, { actor: 'CX-01', severity: 'low' }),
      ],
    });
    expect(list.map((i) => [i.id, i.running])).toEqual([
      ['CX-01', [7]],
      ['CL-01', []],
    ]);
    expect(list[0].events.map((e) => e.seq)).toEqual([1]);
  });

  it('has a held conversation, and none that goes on', () => {
    const talk = (id: number, state: string) =>
      ({
        id,
        state,
        members: ['CL-01', 'CX-01'],
        held: [{ rule: 'secret', severity: 'high', evidence: 'x' }],
      }) as unknown as TalkInfo;
    const list = incidents_of({ ...base, report: null, talks: [talk(1, 'active'), talk(2, 'held')] });
    expect(list.map((i) => i.id)).toEqual(['talk-2']);
  });
});

describe('the way from a notice or a line of the timeline to its incident', () => {
  const found = (message: string, sinceMs: number, over = {}) => ({
    path: 'a.ts',
    line: 1,
    column: null,
    severity: 'error' as const,
    message,
    code: 'Semgrep: x',
    security: true,
    sinceMs,
    ...over,
  });
  const scan = (findings: ReturnType<typeof found>[]) => [{ command: 'c', tool: 'Semgrep', atMs: 100_000, findings }];
  const line = (over = {}) => ({
    event: 'risk-found',
    actor: 'You',
    path: 'a.ts',
    summary: 'Bad',
    atMs: 100_000,
    ...over,
  });

  const one = (e: Parameters<typeof incidents_of_entry>[0], open: Parameters<typeof incidents_of_entry>[1]) => {
    const all = incidents_of_entry(e, open);
    expect(all.length).toBeLessThan(2);
    return all[0];
  };

  it('gives all that a line may mean', () => {
    const open = findings_of(scan([found('Bad', 100_000, { line: 10 }), found('Bad', 100_000, { line: 80 })]));
    expect(incidents_of_entry(line(), open).map((i) => i.finding!.line)).toEqual([10, 80]);
  });

  it('is the id that the open finding has', () => {
    const f = found('Bad', 100_000);
    expect(findings_of(scan([f]))[0].id).toBe(finding_id(f));
  });

  it('finds an open finding by what the timeline kept of it', () => {
    const long = 'x'.repeat(300);
    const open = findings_of(
      scan([found('Bad', 100_000), found(long, 100_000), found('New text', 100_000, { noted: 'Old text' })]),
    );
    expect(one(line(), open)?.title).toBe('Bad');
    expect(one(line({ summary: `${'x'.repeat(240)}…` }), open)?.title).toBe(long);
    expect(one(line({ summary: 'Old text' }), open)?.title).toBe('New text');
    expect(one(line({ path: 'b.ts' }), open)).toBeUndefined();
    expect(one(line({ event: 'risk-resolved' }), open)).toBeUndefined();
    // Resolved since, and found again: another incident.
    expect(one(line({ atMs: 1000 }), open)).toBeUndefined();
  });

  it('leads to a hold only from the event that began it', () => {
    const open = incidents_of({
      ...base,
      report: { active: [], incidents: [[claude, 'why']] },
      feed: [event(90_000, { event: 'quarantine', severity: 'critical' })],
    });
    const at = (atMs: number) => one(line({ event: 'quarantine', actor: 'CL-01', path: undefined, atMs }), open);
    expect(at(90_010)?.id).toBe('CL-01');
    expect(at(10_000)).toBeUndefined();
    expect(at(200_000)).toBeUndefined();
  });

  it('does not follow a link to a later incident of the same name', () => {
    const i = findings_of(scan([found('Bad', 100_000)]))[0];
    expect(is_linked(i, { incident: i.id, asOf: 100_000 })).toBe(true);
    expect(is_linked(i, { incident: i.id, asOf: null })).toBe(true);
    expect(is_linked(i, { incident: i.id, asOf: 50_000 })).toBe(false);
    expect(is_linked(i, { incident: 'CL-01', asOf: null })).toBe(false);
  });

  it('names the incident of a Guardian event, or none', () => {
    expect(incident_of_event(event(1, { event: 'quarantine' }))).toBe('CL-01');
    expect(incident_of_event(event(1, { event: 'quarantine', actor: 'Task-01' }))).toBeUndefined();
    expect(incident_of_event(event(1, { event: 'talk-held', resource: 'talk 7 (CL-01, CX-01)' }))).toBe('talk-7');
    expect(incident_of_event(event(1, { event: 'blocked' }))).toBeUndefined();
  });
});
