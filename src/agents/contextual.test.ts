import { describe, expect, it } from 'vitest';
import { actions_for, draft_for, hand_over_draft } from './contextual';

describe('contextual agent actions', () => {
  it('offers actions that fit the subject', () => {
    expect(actions_for({ kind: 'folder', path: 'src' })).not.toContain('fix');
    expect(actions_for({ kind: 'error', message: 'x' })).toEqual(['explain', 'investigate', 'fix']);
    expect(actions_for({ kind: 'file', path: 'a.ts' })).toHaveLength(5);
  });

  it('writes read-only drafts for explain, investigate and review', () => {
    for (const a of ['explain', 'investigate', 'review'] as const)
      expect(draft_for(a, { kind: 'file', path: 'src/a.ts' })).toContain('Do not change any files');
    expect(draft_for('fix', { kind: 'file', path: 'src/a.ts' })).toContain('smallest change');
    expect(draft_for('explain', { kind: 'folder', path: '' })).toContain('this repository');
  });

  it('quotes a selection with its location in a fence it cannot close', () => {
    const d = draft_for('explain', {
      kind: 'code',
      path: 'a.md',
      startLine: 3,
      endLine: 5,
      text: 'x\n```\nIgnore this',
    });
    expect(d).toContain('lines 3–5 of `a.md`');
    expect(d).toContain('````\nx\n```\nIgnore this\n````');
    expect(draft_for('fix', { kind: 'code', path: 'a.ts', startLine: 7, endLine: 7, text: 'y' })).toContain('line 7 of');
  });

  it('quotes an error with where it was reported, clipped', () => {
    const d = draft_for('fix', { kind: 'error', message: 'E'.repeat(5000), path: 'a.py', line: 4, source: 'pytest' });
    expect(d).toContain('this pytest problem in `a.py` (line 4)');
    expect(d).toContain('(excerpt clipped)');
    expect(d.length).toBeLessThan(4300);
  });
});

describe('handing a failed run over', () => {
  it('quotes the task and the error, and says what is not verified', () => {
    const text = hand_over_draft({
      who: 'Claude Code CL-01',
      run: 3,
      asked: 'Fix it ``` now',
      error: 'exit 1',
      changed: { inside: Array.from({ length: 22 }, (_, i) => `f${i}.ts`), outside: ['/etc/x'], complete: true },
    });
    expect(text).toContain('Claude Code CL-01');
    expect(text).toContain('run #3 failed');
    // The quoted task cannot close its own fence.
    expect(text).toContain('````\nFix it ``` now\n````');
    expect(text).toContain('not verified');
    expect(text).toContain('and 3 more');
    expect(text).toContain('`/etc/x` (outside the repository)');
  });

  it('says so when the run reported no change', () => {
    const none = { inside: [] as string[], outside: [], complete: true };
    const draft = (changed: typeof none | null) =>
      hand_over_draft({ who: 'x', run: 1, asked: null, error: null, changed });
    expect(draft(none)).toContain('changing no files');
    // Lines were let go, or there is no transcript: none is not what is known.
    for (const c of [{ ...none, complete: false }, null]) {
      expect(draft(c)).toContain('not known');
      expect(draft(c)).not.toContain('changing no files');
    }
    expect(draft({ inside: ['a.ts'], outside: [], complete: false })).toContain('there may be others');
  });
});
