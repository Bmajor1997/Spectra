import { describe, expect, it } from 'vitest';
import type { TimelineEntry } from '../bridge';
import {
  GAP_MS,
  by_actors,
  messages_at,
  step_delay,
  gaps,
  next_significant,
  agents_at,
  state_at,
  run_of,
  is_significant,
} from './playback';

let t = 0;
const e = (over: Partial<TimelineEntry>): TimelineEntry => ({
  atMs: (t += 1000),
  category: 'Agent',
  event: 'agent-message',
  outcome: 'Message',
  severity: 'informational',
  actor: 'CL-01',
  source: 'observed',
  summary: '',
  ...over,
});

const record = () => {
  t = 0;
  return [
    e({ event: 'repository-opened', category: 'Repository', actor: 'Spectra', summary: 'Opened on main at abc1234' }),
    e({
      event: 'assignment-created',
      category: 'Assignment',
      actor: 'You',
      outcome: 'Created',
      summary: 'assignment 2 in r0123456789abcdef',
    }),
    e({
      event: 'assignment-state',
      category: 'Assignment',
      actor: 'You',
      outcome: 'Status changed',
      summary: 'assignment 2 in r0123456789abcdef: Start',
    }),
    e({ event: 'launch-approved', outcome: 'Started', summary: 'run #4 · CL-01' }),
    e({
      event: 'file-reported',
      category: 'File',
      source: 'reported',
      outcome: 'Changed (reported)',
      path: 'src/a.ts',
      summary: 'src/a.ts',
      run: 4,
    }),
    e({ event: 'agent-message', source: 'reported', summary: 'Capped the size', run: 4 }),
    e({ event: 'process-success', outcome: 'Completed', summary: 'run #4 · CL-01' }),
    e({
      event: 'check-ended',
      category: 'Check',
      actor: 'You',
      outcome: 'Failed (exit 1)',
      summary: 'npm test · 2.0 s',
    }),
    e({
      event: 'quarantine',
      category: 'Quarantine',
      severity: 'critical',
      actor: 'Spectra',
      outcome: 'Quarantined',
      summary: 'CX-01 session',
    }),
    e({
      event: 'assignment-state',
      category: 'Assignment',
      actor: 'You',
      outcome: 'Status changed',
      summary: 'assignment 2 in r0123456789abcdef: Complete',
    }),
    e({
      event: 'assignment-verified',
      category: 'Assignment',
      actor: 'You',
      source: 'verified',
      outcome: 'Verification accepted',
      summary: 'assignment 2 in r0123456789abcdef: Verify',
    }),
  ];
};

describe('replay reconstruction', () => {
  it('rebuilds runs, files, checks, incidents and assignments up to the cursor only', () => {
    const r = record();
    const early = state_at(r, 4);
    expect(early.runs).toEqual([{ run: 4, actor: 'CL-01', status: 'running', messages: 0 }]);
    expect(early.files).toEqual([expect.objectContaining({ path: 'src/a.ts', source: 'reported' })]);
    expect(early.checks).toEqual([]);
    expect(early.assignments[0]).toMatchObject({ id: 2, status: 'Active' });

    const all = state_at(r, r.length - 1);
    expect(all.runs[0]).toMatchObject({ status: 'completed', messages: 1 });
    expect(all.checks.map((c) => c.outcome)).toEqual(['Failed (exit 1)']);
    expect(all.incidents.map((c) => c.event)).toEqual(['quarantine']);
    expect(all.assignments[0].status).toBe('Verified');
    expect(all.assignments[0].history.map((h) => h.detail)).toEqual(['', 'Start', 'Complete', 'Verify']);
  });

  it('finds the run an entry belongs to', () => {
    expect(run_of(e({ run: 3 }))).toBe(3);
    expect(run_of(e({ summary: 'run #12 · CX-01 · offline profile' }))).toBe(12);
    expect(run_of(e({ summary: 'nothing' }))).toBeUndefined();
  });

  it('shows the conversation a run had up to the cursor', () => {
    const r = record();
    expect(messages_at(r, 4, 4)).toEqual([]);
    expect(messages_at(r, 6, 4).map((m) => m.summary)).toEqual(['Capped the size']);
  });
});

describe('agents and Guardian in Replay', () => {
  it('are as the record has them at the cursor, and not later', () => {
    const r = record();
    expect(agents_at(r, 2)).toMatchObject({ agents: [], guardian: { level: 'ready' } });
    expect(agents_at(r, 4)).toMatchObject({
      agents: [{ id: 'CL-01', path: 'src/a.ts', state: 'working' }],
      guardian: { level: 'monitoring' },
    });
    expect(agents_at(r, 6).agents[0].state).toBe('completed');
  });
  it('show a quarantine until its release', () => {
    t = 0;
    const r = [
      e({ event: 'file-reported', path: 'a.ts' }),
      e({ event: 'quarantine', category: 'Quarantine', summary: 'wrote outside' }),
      e({ event: 'worktree-paused', actor: 'You' }),
      e({ event: 'release-hold', actor: 'You' }),
    ];
    expect(agents_at(r, 1)).toMatchObject({
      agents: [{ state: 'quarantined', note: 'wrote outside' }],
      guardian: { level: 'warning' },
    });
    expect(agents_at(r, 3)).toMatchObject({ agents: [{ state: 'unknown' }], guardian: { level: 'ready' } });
    expect(agents_at([r[2]], 0).guardian.level).toBe('halted');
  });
  it('know a release without a quarantine, and which stop it ends', () => {
    t = 0;
    const r = [
      e({ event: 'worktree-paused', actor: 'You' }),
      e({ event: 'policy-changed', actor: 'You', outcome: 'Holds released' }),
      e({ event: 'global-pause', actor: 'You' }),
      e({ event: 'policy-changed', actor: 'You', outcome: 'Holds released' }),
      e({ event: 'resume-consent', actor: 'You' }),
    ];
    expect(r.map((_, i) => agents_at(r, i).guardian.level)).toEqual(['halted', 'ready', 'halted', 'halted', 'ready']);
  });
  it('close a run that was approved and could not start, and no other', () => {
    t = 0;
    const r = [
      e({ event: 'launch-approved', summary: 'run #3 · CL-01' }),
      e({ event: 'launch-failed', outcome: 'Not started', summary: 'No such program' }),
      e({ event: 'launch-approved', summary: 'run #4 · CL-01' }),
      e({ event: 'agent-message', run: 4 }),
      e({ event: 'launch-failed', outcome: 'Not started', summary: 'Session busy' }),
    ];
    expect(agents_at(r, 1)).toMatchObject({ agents: [{ state: 'failed' }], guardian: { level: 'ready' } });
    expect(agents_at(r, 4)).toMatchObject({ agents: [{ state: 'working' }], guardian: { level: 'monitoring' } });
  });
  it('know a worktree that Guardian held without a quarantined session', () => {
    t = 0;
    const r = [e({ event: 'hold-high', actor: 'Spectra' }), e({ event: 'release-hold', actor: 'You' })];
    expect([agents_at(r, 0), agents_at(r, 1)].map((x) => x.guardian.level)).toEqual(['halted', 'ready']);
  });
  it('take a stop as over once an agent was started again', () => {
    t = 0;
    const r = [e({ event: 'global-pause', actor: 'You' }), e({ event: 'launch-approved', summary: 'run #1 · CL-01' })];
    expect(agents_at(r, 1).guardian.level).toBe('monitoring');
  });
  it('do not call a run completed whose actions were refused', () => {
    t = 0;
    const r = [
      e({ event: 'launch-approved', summary: 'run #1 · CL-01' }),
      e({ event: 'process-incomplete', summary: 'run #1 · CL-01' }),
    ];
    expect(state_at(r, 1).runs[0].status).toBe('incomplete');
    expect(agents_at(r, 1).agents[0].state).toBe('failed');
  });
  it('keep the runs of two launches apart, though their numbers are the same', () => {
    t = 0;
    const r = [
      e({ event: 'launch-approved', summary: 'run #1 · CL-01' }),
      e({ event: 'process-success', summary: 'run #1 · CL-01' }),
      e({ event: 'agent-message', run: 1 }),
      e({ event: 'launch-approved', summary: 'run #2 · CL-02', actor: 'CL-02' }),
      e({ event: 'launch-approved', summary: 'run #1 · CX-01', actor: 'CX-01' }),
    ];
    expect(agents_at(r, 2).agents[0].state).toBe('completed');
    const now = agents_at(r, 4);
    expect(now.agents.map((a) => [a.id, a.state])).toEqual([
      ['CL-01', 'completed'],
      ['CL-02', 'unknown'],
      ['CX-01', 'working'],
    ]);
    expect(now.guardian.text).toMatch(/^1 agent run open/);
  });
});

describe('replay navigation', () => {
  it('jumps between significant events', () => {
    const r = record();
    expect(is_significant(r[5])).toBe(false);
    expect(next_significant(r, 0, 1)).toBe(6); // the run completing
    expect(next_significant(r, 6, 1)).toBe(7); // the failed check
    expect(next_significant(r, 7, -1)).toBe(6);
    expect(next_significant(r, r.length - 1, 1)).toBe(-1);
    const passed = e({ event: 'check-ended', category: 'Check', outcome: 'Passed' });
    expect(is_significant(passed)).toBe(false);
  });

  it('filters by actor and paces playback', () => {
    const r = record();
    expect(by_actors(r, new Set(['You'])).every((x) => x.actor === 'You')).toBe(true);
    expect(by_actors(r, new Set())).toHaveLength(r.length);
    expect(step_delay(r, 0, 1)).toBe(1000);
    expect(step_delay(r, 0, 4)).toBe(250);
    const far = [e({ atMs: 0 }), e({ atMs: 10 * 60 * 60 * 1000 })];
    expect(step_delay(far, 0, 1)).toBe(1500);
  });

  it('marks long pauses in the record as gaps', () => {
    const r = [e({ atMs: 0 }), e({ atMs: 1000 }), e({ atMs: 1000 + GAP_MS + 1 })];
    expect([...gaps(r)]).toEqual([[2, GAP_MS + 1]]);
  });
});
