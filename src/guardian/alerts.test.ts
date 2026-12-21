import { describe, expect, it } from 'vitest';
import { addNotice, GROUP_MS, type Notice } from '../state/notifications';
import type { Activity } from './center';
import { ALERTING, fromActivity } from './alerts';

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
    const q = fromActivity(act('quarantine'))!;
    expect(q.tone).toBe('error');
    expect(q.title).toBe('Guardian quarantined CX-01');
    expect(q.target).toEqual({ kind: 'guardian', section: 'Threats and Incidents' });
    expect(q.repoId).toBe('r0123456789abcdef');
    expect(fromActivity(act('talk-held', 'CL-02'))!.title).toBe('Guardian held a message from CL-02');
    expect(ALERTING).toEqual(expect.arrayContaining(['quarantine', 'talk-held', 'blocked', 'signal-unconfirmed']));
    expect(fromActivity(act('assignment-out-of-scope', 'CX-01'))!.title).toBe(
      'CX-01 touched a file outside its assignment',
    );
    expect(fromActivity(act('read-only-write', 'CL-02'))!.tone).toBe('error');
  });

  it('stay quiet for routine events and for what the developer did', () => {
    for (const e of ['talk-turn', 'operation-approved', 'launch-approved', 'process-success', 'relay-approved'])
      expect(fromActivity(act(e))).toBeNull();
    // Stops and approvals the developer made are recorded, not announced back to them.
    expect(fromActivity(act('global-pause', 'You'))).toBeNull();
    expect(fromActivity(act('worktree-paused', 'You'))).toBeNull();
    expect(fromActivity(act('blocked', 'You'))).toBeNull();
  });

  it('never put the affected resource in the notice', () => {
    const n = fromActivity(act('blocked', 'CX-01', { resource: 'secret-looking/path.env' }))!;
    expect(JSON.stringify(n)).not.toContain('path.env');
  });

  it('group repeats, keep the count and only call attention when new or louder', () => {
    const n = (id: number, at: number, tone: Notice['tone'] = 'warning'): Notice => ({
      ...fromActivity(act('blocked', 'CX-01', { atMs: at }))!,
      id,
      tone,
    });
    let r = addNotice([], n(1, 0));
    expect(r.fresh).toBe(true);
    r = addNotice(r.items, n(2, 1000));
    expect(r.fresh).toBe(false);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].count).toBe(2);
    expect(r.items[0].id).toBe(1);
    r = addNotice(r.items, n(3, 2000, 'error'));
    expect(r.fresh).toBe(true);
    expect(r.items[0].tone).toBe('error');
    expect(r.items[0].count).toBe(3);
    // After the grouping window a repeat is a new notice.
    r = addNotice(r.items, n(4, 2000 + GROUP_MS));
    expect(r.fresh).toBe(true);
    expect(r.items).toHaveLength(2);
    // Other agents are not folded together.
    const other = { ...fromActivity(act('blocked', 'CL-01', { atMs: 3000 }))!, id: 5 };
    expect(addNotice(r.items, other).items).toHaveLength(3);
  });
});
