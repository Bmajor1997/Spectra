import { describe, expect, it } from 'vitest';
import { talkSummary, type TalkInfo } from './talks';

const base: TalkInfo = {
  id: 1,
  first: 'CL-01',
  second: 'CX-01',
  purpose: 'Independent review',
  objective: 'Check the parser fix',
  turns: 4,
  used: 2,
  isolated: true,
  openedAtMs: 0,
  state: 'active',
  reason: null,
  log: [
    { run: 2, from: 'CL-01', to: 'CX-01', findings: [] },
    { run: 3, from: 'CX-01', to: 'CL-01', findings: [{ rule: 'Destructive', severity: 'moderate', evidence: 'git reset --hard' }] },
  ],
  held: [],
  current: 3,
};
const answer = (t: TalkInfo, q: string) => talkSummary(t).find(([k]) => k === q)?.[1];

describe('conversation summary', () => {
  it('answers who, what, why, where, how and what next from the native record', () => {
    expect(talkSummary(base).map(([q]) => q)).toEqual(['Who', 'What', 'Why', 'Where', 'How', "What's next"]);
    expect(answer(base, 'Who')).toBe('CL-01 and CX-01');
    expect(answer(base, 'What')).toBe('Independent review, 2 of 4 turns');
    expect(answer(base, 'How')).toBe('Spectra carried each reply; Guardian recorded 1 finding');
    expect(answer(base, "What's next")).toBe('Waiting for run #3; 2 turns left after it');
  });
  it('says when it is held or ended', () => {
    expect(answer({ ...base, state: 'held', current: null }, "What's next")).toMatch(/held message/);
    expect(answer({ ...base, state: 'ended', reason: 'Turn budget used', current: null }, "What's next")).toBe(
      'Ended: Turn budget used',
    );
    expect(answer({ ...base, log: [], isolated: false }, 'Where')).toBe('This worktree, unsandboxed runs');
  });
});
