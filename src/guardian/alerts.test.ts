import { describe, expect, it } from 'vitest';
import { add_notice, GROUP_MS, type Notice } from '../state/notifications';
import type { Activity } from './center';
import { ALERTING, feed_notice, activity_notice } from './alerts';

const act = (event: string, actor = 'CX-01', over: Partial<Activity> = {}): Activity => ({
  seq: 1,
  atMs: 1000,
  event,
  category: 'Incident',
  severity: 'high',
  outcome: '',
  actor,
  resource: 'r0123456789abcdef',
  repo: 'r0123456789abcdef',
  ...over,
});

describe('Guardian notices', () => {
  it('raise a notice for incidents an agent caused, opening the right section', () => {
    const q = activity_notice(act('quarantine'))!;
    expect(q.tone).toBe('error');
    expect(q.title).toBe('Guardian quarantined CX-01');
    expect(q.target).toMatchObject({ kind: 'guardian', section: 'Threats and Incidents', incident: expect.any(String) });
    expect(q.repoId).toBe('r0123456789abcdef');
    expect(activity_notice(act('talk-held', 'CL-02'))!.title).toBe('Guardian held a message from CL-02');
    expect(ALERTING).toEqual(expect.arrayContaining(['quarantine', 'talk-held', 'blocked', 'signal-unconfirmed']));
    expect(activity_notice(act('assignment-out-of-scope', 'CX-01'))!.title).toBe(
      'CX-01 touched a file outside its assignment',
    );
    expect(activity_notice(act('read-only-write', 'CL-02'))!.tone).toBe('error');
  });

  it('stay quiet for routine events and for what the developer did', () => {
    for (const e of ['talk-turn', 'operation-approved', 'launch-approved', 'process-success', 'relay-approved'])
      expect(activity_notice(act(e))).toBeNull();
    // Stops and approvals the developer made are recorded, not announced back to them.
    expect(activity_notice(act('global-pause', 'You'))).toBeNull();
    expect(activity_notice(act('worktree-paused', 'You'))).toBeNull();
    expect(activity_notice(act('blocked', 'You'))).toBeNull();
  });

  it('say that a launch was refused at the limit, apart from any other refusal', () => {
    expect(activity_notice(act('launch-over-ceiling', 'CL-01'))).toMatchObject({
      category: 'resource',
      title: 'CL-01 could not start: launch ceiling reached',
    });
    expect(activity_notice(act('blocked', 'CL-01'))!.title).toBe('Guardian refused a request from CL-01');
  });

  it('never put the affected resource in the notice', () => {
    const n = activity_notice(act('blocked', 'CX-01', { resource: 'secret-looking/path.env' }))!;
    expect(JSON.stringify(n)).not.toContain('path.env');
  });

  it('group repeats, keep the count and only call attention when new or louder', () => {
    const n = (id: number, at: number, tone: Notice['tone'] = 'warning'): Notice => ({
      ...activity_notice(act('blocked', 'CX-01', { atMs: at }))!,
      id,
      tone,
    });
    let r = add_notice([], n(1, 0));
    expect(r.fresh).toBe(true);
    r = add_notice(r.items, n(2, 1000));
    expect(r.fresh).toBe(false);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].count).toBe(2);
    expect(r.items[0].id).toBe(1);
    r = add_notice(r.items, n(3, 2000, 'error'));
    expect(r.fresh).toBe(true);
    expect(r.items[0].tone).toBe('error');
    expect(r.items[0].count).toBe(3);
    // After the grouping window a repeat is a new notice.
    r = add_notice(r.items, n(4, 2000 + GROUP_MS));
    expect(r.fresh).toBe(true);
    expect(r.items).toHaveLength(2);
    // Other agents are not folded together.
    const other = { ...activity_notice(act('blocked', 'CL-01', { atMs: 3000 }))!, id: 5 };
    expect(add_notice(r.items, other).items).toHaveLength(3);
  });
});

describe('assignment and runtime notices', () => {
  it('list completion and verification, read when the developer did it', () => {
    const done = activity_notice(
      act('assignment-state', 'You', { resource: 'assignment 3 in r0123456789abcdef: Complete' }),
    )!;
    expect(done).toMatchObject({ category: 'assignment', read: true, title: 'Assignment 3 marked complete by you' });
    expect(done.detail).toMatch(/not verification/);
    expect(done.target).toEqual({ kind: 'mission' });
    const verified = activity_notice(
      act('assignment-verified', 'You', { resource: 'assignment 3 in r0123456789abcdef: Verify' }),
    )!;
    expect(verified).toMatchObject({ category: 'resolution', tone: 'ok' });
    expect(
      activity_notice(act('assignment-state', 'You', { resource: 'assignment 3 in r0123456789abcdef: Pause' })),
    ).toBeNull();
    // A withheld or unexpected subject raises nothing.
    expect(activity_notice(act('assignment-state', 'You', { resource: '[withheld: looks sensitive]' }))).toBeNull();
  });

  it('categorise Guardian events', () => {
    expect(activity_notice(act('quarantine'))!.category).toBe('quarantine');
    expect(activity_notice(act('talk-held'))!.category).toBe('incident');
    expect(activity_notice(act('blocked'))!.category).toBe('security');
    expect(activity_notice(act('signal-unconfirmed'))!.category).toBe('runtime');
  });

  it('report losing and regaining the activity feed as one group', () => {
    expect(feed_notice(true)).toMatchObject({ category: 'runtime', tone: 'error', group: 'guardian-feed' });
    expect(feed_notice(false).tone).toBe('ok');
  });
});
