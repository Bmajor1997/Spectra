import { describe, expect, it } from 'vitest';
import { at_least, describe_anchor, filter_activity, merge_activity, SECTIONS, type Activity } from './center';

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
    let feed = merge_activity([], [a(1, 'low'), a(2, 'high')]);
    feed = merge_activity(feed, [a(2, 'high'), a(3, 'low')]);
    expect(feed.map((x) => x.seq)).toEqual([1, 2, 3]);
    const many = Array.from({ length: 600 }, (_, i) => a(i + 10, 'low'));
    const kept = merge_activity(feed, many);
    expect(kept).toHaveLength(500);
    expect(kept.at(-1)?.seq).toBe(609);
    const stop = { ...a(4, 'moderate'), event: 'signal-unconfirmed' };
    expect(merge_activity([stop], many)[0]).toBe(stop);
  });
  it('filters by category and minimum severity, newest first', () => {
    const feed = [a(1, 'informational'), a(2, 'high', 'Quarantine'), a(3, 'critical', 'Quarantine'), a(4, 'moderate')];
    expect(filter_activity(feed, '', 'high').map((x) => x.seq)).toEqual([3, 2]);
    expect(filter_activity(feed, 'Agent', 'informational').map((x) => x.seq)).toEqual([4, 1]);
    expect(at_least('moderate', 'low')).toBe(true);
    expect(at_least('low', 'moderate')).toBe(false);
  });
});

describe('key-store checkpoint', () => {
  it('says plainly whether a rewrite would be detected', () => {
    expect(describe_anchor(null).text).toMatch(/not checked yet/);
    const ok = describe_anchor({ state: 'matches', records: 12, store: 'Windows Credential Manager' });
    expect(ok.severity).toBe('informational');
    expect(ok.text).toMatch(/receipt 12 is checkpointed in Windows Credential Manager/);
    const none = describe_anchor({ state: 'unavailable', reason: 'No session bus', store: null });
    expect(none.severity).toBe('moderate');
    expect(none.text).toMatch(/relies on the journal files alone/);
    const bad = describe_anchor({
      state: 'mismatch',
      reason: 'Receipt 12 differs.',
      records: 12,
      store: 'the macOS Keychain',
    });
    expect(bad.severity).toBe('critical');
    expect(bad.text).toMatch(/does not match its checkpoint in the macOS Keychain\. Receipt 12 differs\./);
  });
});
