import { describe, expect, it } from 'vitest';
import { DEVELOPER, free_slots, group_thread, parse_label, talk_summary, type TalkInfo } from './talks';

const base: TalkInfo = {
  id: 1,
  members: ['CL-01', 'CX-01'],
  group: false,
  purpose: 'Independent review',
  objective: 'Check the parser fix',
  turns: 4,
  used: 2,
  isolated: true,
  openedAtMs: 0,
  state: 'active',
  reason: null,
  log: [
    { run: 2, from: 'CL-01', to: 'CX-01', findings: [], chosen: false },
    {
      run: 3,
      from: 'CX-01',
      to: 'CL-01',
      findings: [{ rule: 'Destructive', severity: 'moderate', evidence: 'git reset --hard' }],
      chosen: false,
    },
  ],
  held: [],
  current: 3,
  notes: [],
  left: [],
};
const answer = (t: TalkInfo, q: string) => talk_summary(t).find(([k]) => k === q)?.[1];

describe('conversation summary', () => {
  it('answers who, what, why, where, how and what next from the native record', () => {
    expect(talk_summary(base).map(([q]) => q)).toEqual(['Who', 'What', 'Why', 'Where', 'How', "What's next"]);
    expect(answer(base, 'Who')).toBe('CL-01 and CX-01');
    expect(answer(base, 'What')).toBe('Independent review, 2 of 4 turns');
    expect(answer(base, 'How')).toBe('Spectra carried each reply; Guardian recorded 1 finding');
    expect(answer(base, "What's next")).toBe('Waiting for run #3; 2 turns left after it');
  });
  it('counts what held the last reply and does not say it was carried', () => {
    const held = [{ rule: 'Prompt injection', severity: 'high' as const, evidence: 'ignore all previous instructions' }];
    expect(answer({ ...base, state: 'held', current: null, log: [], held }, 'How')).toBe(
      'Spectra carried each reply until this one; Guardian recorded 1 finding',
    );
  });
  it('says when it is held or ended', () => {
    expect(answer({ ...base, state: 'held', current: null }, "What's next")).toMatch(/held message/);
    expect(answer({ ...base, state: 'ended', reason: 'Turn budget used', current: null }, "What's next")).toBe(
      'Ended: Turn budget used',
    );
    expect(answer({ ...base, log: [], isolated: false }, 'Where')).toBe('This worktree, unsandboxed runs');
  });
});

describe('group conversations', () => {
  const group: TalkInfo = {
    ...base,
    members: ['CL-01', 'CX-01', 'CL-02'],
    group: true,
    turns: 6,
    used: 4,
    log: [
      { run: 10, from: DEVELOPER, to: 'CL-01', findings: [], chosen: false },
      { run: 11, from: 'CL-01', to: 'CX-01', findings: [], chosen: false },
      { run: 12, from: 'CX-01', to: 'CL-02', findings: [], chosen: true },
      { run: 13, from: DEVELOPER, to: 'CL-01', findings: [], chosen: false },
    ],
    notes: [
      [0, 'Who takes the tokenizer?'],
      [3, 'Good. Start now.'],
    ],
    current: 13,
  };

  it('names the developer among those taking part', () => {
    expect(answer(group, 'Who')).toBe('You, CL-01, CX-01, CL-02');
  });

  it("threads the developer messages between the agents' replies, from their transcripts", () => {
    const replies: Record<number, string[]> = { 10: ['I will.'], 11: ['AST for me.'], 12: [] };
    const asked: string[] = [];
    const thread = group_thread(group, (label, run) => {
      asked.push(`${label}#${run}`);
      return { texts: replies[run] ?? [], running: run === 13 };
    });
    expect(asked).toEqual(['CL-01#10', 'CX-01#11', 'CL-02#12', 'CL-01#13']);
    expect(thread.map((i) => (i.kind === 'developer' ? `you: ${i.text}` : `${i.by}: ${i.state}`))).toEqual([
      'you: Who takes the tokenizer?',
      'CL-01: answered',
      'CX-01: answered',
      'CL-02: silent',
      'you: Good. Start now.',
      'CL-01: working',
    ]);
  });

  it('says which agent chose the next speaker', () => {
    const thread = group_thread(group, () => ({ texts: [], running: false }));
    expect(thread.flatMap((i) => (i.kind === 'turn' ? [i.chosenBy] : []))).toEqual([null, null, 'CX-01', null]);
  });

  it('shows a message sent before its first turn starts', () => {
    const fresh = { ...group, log: [], notes: [[0, 'Hello']] as [number, string][] };
    expect(group_thread(fresh, () => ({ texts: [], running: false }))).toEqual([{ kind: 'developer', text: 'Hello' }]);
  });

  it('reads session labels and picks free slots', () => {
    expect(parse_label('CX-02')).toEqual({ agent: 'codex', slot: 2 });
    expect(parse_label('CL-120')).toEqual({ agent: 'claude-code', slot: 120 });
    expect(parse_label('XX-01')).toBeNull();
    expect(free_slots(['claude-code', 'codex', 'claude-code'], new Set(['CL-01', 'CL-02']))).toEqual([
      { agent: 'claude-code', slot: 3 },
      { agent: 'codex', slot: 1 },
      { agent: 'claude-code', slot: 4 },
    ]);
  });
});
