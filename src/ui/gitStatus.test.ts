import { describe, expect, it } from 'vitest';
import { parseStatus } from './gitStatus';

const z = (...rows: string[]) => rows.map((r) => r + '\0').join('');

describe('git status sides', () => {
  it('tells a staged edit from an unstaged one', () => {
    expect(parseStatus(z('M  a.ts', ' M b.ts'))).toEqual({
      conflicts: [],
      staged: [{ path: 'a.ts', what: 'modified' }],
      unstaged: [{ path: 'b.ts', what: 'modified' }],
    });
  });
  it('lists a file with staged and later edits on both sides', () => {
    const s = parseStatus(z('AM src/new file.ts'));
    expect(s.staged).toEqual([{ path: 'src/new file.ts', what: 'new file' }]);
    expect(s.unstaged).toEqual([{ path: 'src/new file.ts', what: 'modified' }]);
  });
  it('never offers an untracked file or a conflict as staged', () => {
    const s = parseStatus(z('?? c.ts', 'UU d.ts', 'AA e.ts', 'D  f.ts'));
    expect(s.staged.map((f) => f.path)).toEqual(['f.ts']);
    expect(s.unstaged).toEqual([{ path: 'c.ts', what: 'new file, untracked' }]);
    expect(s.conflicts.map((f) => f.path)).toEqual(['d.ts', 'e.ts']);
  });
  it('is empty for a clean worktree', () => {
    expect(parseStatus('')).toEqual({ conflicts: [], staged: [], unstaged: [] });
  });
});
