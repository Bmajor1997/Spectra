import { describe, expect, it } from 'vitest';
import { pending_decisions, type AttentionInput } from './attention';

const quiet: AttentionInput = { approvals: [], handoffs: 0, alerts: [], heldTalks: 0, conflicts: 0 };

describe('Attention', () => {
  it('is empty when nothing waits, and does not invent an entry for approvals it could not read', () => {
    expect(pending_decisions(quiet)).toEqual([]);
    expect(pending_decisions({ ...quiet, approvals: null })).toEqual([]);
  });

  it('puts the approval that expires first on top, then Guardian, handoffs and conflicts', () => {
    const list = pending_decisions({
      approvals: [
        { title: 'later', risk: 'moderate', initiator: 'CL-01', expiresInMs: 60_000 },
        { title: 'sooner', risk: 'critical', initiator: 'CX-01', expiresInMs: 9_400 },
      ],
      handoffs: 2,
      alerts: [{ tone: 'error', text: 'All agents are stopped.' }],
      heldTalks: 1,
      conflicts: 1,
    });
    expect(list.map((d) => d.title)).toEqual([
      'sooner',
      'later',
      'All agents are stopped.',
      '1 agent conversation held for your review',
      '2 handoffs waiting for your approval',
      '1 file with merge conflicts',
    ]);
    expect(list[0]).toMatchObject({ tone: 'error', to: 'approvals' });
    expect(list[0].detail).toContain('expires in 9 s');
    expect(list[1].tone).toBe('warning');
  });
});
