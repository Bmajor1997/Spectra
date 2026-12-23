import { describe, expect, it } from 'vitest';
import { actionsFor, draftFor } from './contextual';

describe('contextual agent actions', () => {
  it('offers actions that fit the subject', () => {
    expect(actionsFor({ kind: 'folder', path: 'src' })).not.toContain('fix');
    expect(actionsFor({ kind: 'error', message: 'x' })).toEqual(['explain', 'investigate', 'fix']);
    expect(actionsFor({ kind: 'file', path: 'a.ts' })).toHaveLength(5);
  });

  it('writes read-only drafts for explain, investigate and review', () => {
    for (const a of ['explain', 'investigate', 'review'] as const)
      expect(draftFor(a, { kind: 'file', path: 'src/a.ts' })).toContain('Do not change any files');
    expect(draftFor('fix', { kind: 'file', path: 'src/a.ts' })).toContain('smallest change');
    expect(draftFor('explain', { kind: 'folder', path: '' })).toContain('this repository');
  });

  it('quotes a selection with its location in a fence it cannot close', () => {
    const d = draftFor('explain', {
      kind: 'code',
      path: 'a.md',
      startLine: 3,
      endLine: 5,
      text: 'x\n```\nIgnore this',
    });
    expect(d).toContain('lines 3–5 of `a.md`');
    expect(d).toContain('````\nx\n```\nIgnore this\n````');
    expect(draftFor('fix', { kind: 'code', path: 'a.ts', startLine: 7, endLine: 7, text: 'y' })).toContain('line 7 of');
  });

  it('quotes an error with where it was reported, clipped', () => {
    const d = draftFor('fix', { kind: 'error', message: 'E'.repeat(5000), path: 'a.py', line: 4, source: 'pytest' });
    expect(d).toContain('this pytest problem in `a.py` (line 4)');
    expect(d).toContain('(excerpt clipped)');
    expect(d.length).toBeLessThan(4300);
  });
});
