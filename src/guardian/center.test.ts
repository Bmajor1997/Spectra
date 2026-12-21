import { describe, expect, it } from 'vitest';
import { atLeast, filterActivity, mergeActivity, SECTIONS, type Activity } from './center';

const a = (seq: number, severity: Activity['severity'], category = 'Agent'): Activity => ({
  seq,
  atMs: seq,
  event: 'e',
  category,
  severity,
  outcome: 'o',
  actor: 'Spectra',
  resource: '',
  repo: null,
});

describe('security center', () => {
  it('has the eight sections the brief names, in order', () => {
    expect(SECTIONS).toEqual([
      'Overview',
      'Live Activity',
      'Threats and Incidents',
      'Authorizations',
      'Agent Monitoring',
      'Audit History',
      'Quarantine and Recovery',
      'Security Policies',
    ]);
  });
  it('merges native activity once, in order, keeping the newest 500', () => {
    let feed = mergeActivity([], [a(1, 'low'), a(2, 'high')]);
    feed = mergeActivity(feed, [a(2, 'high'), a(3, 'low')]);
    expect(feed.map((x) => x.seq)).toEqual([1, 2, 3]);
    const many = Array.from({ length: 600 }, (_, i) => a(i + 10, 'low'));
    const kept = mergeActivity(feed, many);
    expect(kept).toHaveLength(500);
    expect(kept.at(-1)?.seq).toBe(609);
  });
  it('filters by category and minimum severity, newest first', () => {
    const feed = [a(1, 'informational'), a(2, 'high', 'Quarantine'), a(3, 'critical', 'Quarantine'), a(4, 'moderate')];
    expect(filterActivity(feed, '', 'high').map((x) => x.seq)).toEqual([3, 2]);
    expect(filterActivity(feed, 'Agent', 'informational').map((x) => x.seq)).toEqual([4, 1]);
    expect(atLeast('moderate', 'low')).toBe(true);
    expect(atLeast('low', 'moderate')).toBe(false);
  });
});
