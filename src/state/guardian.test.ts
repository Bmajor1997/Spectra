import { describe, expect, it } from 'vitest';
import { describeLevel, level, standing, type GuardianSnapshot } from './guardian';

const base: GuardianSnapshot = { paused: false, monitored: false, active: [], incidents: [] };
const cl1 = { provider: 'claude-code', slot: 1 };
const run = (id: number): GuardianSnapshot['active'][number] => [id, { session: cl1, parent: null }];

describe('Guardian sphere state', () => {
  it('is idle with nothing running and nothing held', () => {
    expect(level(base)).toBe('idle');
    expect(describeLevel(base)).toBe('Guardian · no managed agents running');
  });
  it('monitors only while managed runs are active, and says when they are unsandboxed', () => {
    const s = { ...base, active: [run(1), run(2)] };
    expect(level(s)).toBe('monitoring');
    expect(describeLevel(s)).toBe('Guardian · supervising 2 agent runs');
    expect(describeLevel({ ...s, monitored: true, active: [run(1)] })).toBe('Guardian · supervising 1 agent run · unsandboxed');
  });
  it('asks for attention for a quarantine or a stopped worktree, over activity', () => {
    expect(level({ ...base, active: [run(1)], incidents: [[cl1, 'wrote during a read-only run']] })).toBe('attention');
    expect(describeLevel({ ...base, incidents: [[cl1, 'wrote during a read-only run']] })).toBe('Guardian · 1 quarantined · needs your review');
    expect(level({ ...base, paused: true })).toBe('attention');
    expect(describeLevel({ ...base, paused: true })).toBe('Guardian · this worktree is stopped');
    expect(level({ ...base, stopped: true })).toBe('attention');
    expect(describeLevel({ ...base, stopped: true })).toBe('Guardian · all agents stopped until you resume dispatch');
    expect(level({ ...base, heldTalks: 1 })).toBe('attention');
    expect(describeLevel({ ...base, heldTalks: 1 })).toBe('Guardian · an agent conversation is held for your review');
  });
  it('says which sessions are held, and whether anything can start', () => {
    expect(standing(null)).toEqual({ quarantined: new Set(), stopped: false });
    expect([...standing({ ...base, incidents: [[cl1, 'x']] }).quarantined]).toEqual(['CL-01']);
    expect(standing({ ...base, paused: true }).stopped).toBe(true);
    expect(standing({ ...base, stopped: true }).stopped).toBe(true);
  });
});
