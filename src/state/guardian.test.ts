import { describe, expect, it } from 'vitest';
import { describeLevel, level } from './guardian';

const base = { paused: false, monitored: false, active: [], incidents: [] };

describe('Guardian sphere state', () => {
  it('is idle with nothing running and nothing held', () => {
    expect(level(base)).toBe('idle');
    expect(describeLevel(base)).toBe('Guardian · no managed agents running');
  });
  it('monitors only while managed runs are active, and says when they are unsandboxed', () => {
    const s = { ...base, active: [1, 2] };
    expect(level(s)).toBe('monitoring');
    expect(describeLevel(s)).toBe('Guardian · supervising 2 agent runs');
    expect(describeLevel({ ...s, monitored: true, active: [1] })).toBe('Guardian · supervising 1 agent run · unsandboxed');
  });
  it('asks for attention for a quarantine or a stopped worktree, over activity', () => {
    expect(level({ ...base, active: [1], incidents: [1] })).toBe('attention');
    expect(describeLevel({ ...base, incidents: [1] })).toBe('Guardian · 1 quarantined · needs your review');
    expect(level({ ...base, paused: true })).toBe('attention');
    expect(describeLevel({ ...base, paused: true })).toBe('Guardian · this worktree is stopped');
    expect(level({ ...base, stopped: true })).toBe('attention');
    expect(describeLevel({ ...base, stopped: true })).toBe('Guardian · all agents stopped until you resume dispatch');
    expect(level({ ...base, heldTalks: 1 })).toBe('attention');
    expect(describeLevel({ ...base, heldTalks: 1 })).toBe('Guardian · an agent conversation is held for your review');
  });
});
