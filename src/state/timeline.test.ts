import { describe, expect, it } from 'vitest';
import type { TimelineEntry } from '../bridge';
import { ALL, day_label, filter_entries, distinct_values } from './timeline';

const e = (over: Partial<TimelineEntry>): TimelineEntry => ({
  atMs: 1,
  category: 'Agent',
  event: 'agent-message',
  outcome: 'Message',
  severity: 'informational',
  actor: 'CL-01',
  source: 'reported',
  summary: 'Done',
  ...over,
});

describe('timeline filter', () => {
  const entries = [
    e({ atMs: 1, summary: 'Fixed the parser' }),
    e({
      atMs: 2,
      category: 'Check',
      actor: 'You',
      source: 'observed',
      outcome: 'Failed (exit 1)',
      summary: 'npm test · 3.0 s',
    }),
    e({ atMs: 3, category: 'File', path: 'src/a.ts', summary: 'src/a.ts', outcome: 'Changed (reported)' }),
    e({
      atMs: 4,
      category: 'Assignment',
      actor: 'You',
      source: 'verified',
      outcome: 'Verification accepted',
      summary: 'assignment 2',
    }),
  ];

  it('returns newest first and keeps everything by default', () => {
    expect(filter_entries(entries, ALL).map((x) => x.atMs)).toEqual([4, 3, 2, 1]);
  });

  it('filters by source so reports and observations stay apart', () => {
    expect(filter_entries(entries, { ...ALL, sources: new Set(['verified']) }).map((x) => x.atMs)).toEqual([4]);
    expect(filter_entries(entries, { ...ALL, sources: new Set(['reported']) }).map((x) => x.atMs)).toEqual([3, 1]);
  });

  it('filters by category, actor and text', () => {
    expect(filter_entries(entries, { ...ALL, categories: new Set(['Check']) })).toHaveLength(1);
    expect(filter_entries(entries, { ...ALL, actor: 'You' }).map((x) => x.atMs)).toEqual([4, 2]);
    expect(filter_entries(entries, { ...ALL, query: 'A.TS' }).map((x) => x.atMs)).toEqual([3]);
    expect(filter_entries(entries, { ...ALL, query: 'exit 1' }).map((x) => x.atMs)).toEqual([2]);
  });

  it('lists distinct filter values', () => {
    expect(distinct_values(entries, 'actor')).toEqual(['CL-01', 'You']);
    expect(distinct_values(entries, 'category')).toEqual(['Agent', 'Assignment', 'Check', 'File']);
  });

  it('groups by day', () => {
    const now = new Date(2026, 11, 21, 12);
    expect(day_label(new Date(2026, 11, 21, 1).getTime(), now)).toBe('Today');
    expect(day_label(new Date(2026, 11, 20, 23).getTime(), now)).toBe('Yesterday');
    expect(day_label(new Date(2026, 10, 2).getTime(), now)).not.toBe('Yesterday');
  });
});
