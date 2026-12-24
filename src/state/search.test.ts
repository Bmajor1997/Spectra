import { describe, expect, it } from 'vitest';
import type { SourceFile } from '../bridge';
import { find_in_text, search_files } from './search';

const file = (text: string, extra: Partial<SourceFile> = {}): SourceFile => ({
  path: 'x',
  size: text.length,
  binary: false,
  truncated: false,
  text,
  version: 'v',
  editable: true,
  ...extra,
});

describe('search within files', () => {
  it('finds literal matches with 1-based lines and columns', () => {
    const m = find_in_text('alpha\r\nbeta Alpha alpha\n', 'alpha', false);
    expect(m.map((x) => [x.line, x.column])).toEqual([
      [1, 1],
      [2, 6],
      [2, 12],
    ]);
    expect(find_in_text('Alpha', 'alpha', true)).toEqual([]);
    expect(find_in_text('a.b', '.', false)).toHaveLength(1); // literal, not a pattern
    expect(find_in_text('anything', '', false)).toEqual([]);
  });

  it('reports columns in the original text when lowercasing changes length', () => {
    expect(find_in_text('İ needle', 'NEEDLE', false)).toMatchObject([{ line: 1, column: 3 }]);
    expect(find_in_text('İİ x İ', 'i̇ x', false)).toMatchObject([{ column: 2 }]);
    expect(find_in_text('😀 Ab ab', 'ab', false).map((m) => m.column)).toEqual([4, 7]);
  });

  it('caps matches per call', () => {
    expect(find_in_text('x'.repeat(50), 'x', false, 7)).toHaveLength(7);
  });

  it('searches files, skips binary, truncated and unreadable ones and sorts results', async () => {
    const files: Record<string, SourceFile> = {
      'b.ts': file('needle here'),
      'a.ts': file('no\nneedle'),
      'bin.png': file('needle', { binary: true }),
      'big.txt': file('needle', { truncated: true }),
    };
    const read = async (p: string) => {
      if (!files[p]) throw Error('gone');
      return files[p];
    };
    const s = await search_files([...Object.keys(files), 'missing.ts'], read, 'needle', false, () => false);
    expect(s.results.map((r) => r.path)).toEqual(['a.ts', 'b.ts']);
    expect(s.results[0].matches[0]).toMatchObject({ line: 2, column: 1 });
    expect(s.searched).toBe(2);
    expect(s.skipped).toBe(3);
  });

  it('stops when cancelled', async () => {
    let n = 0;
    const s = await search_files(
      ['a', 'b', 'c'],
      async () => {
        n++;
        return file('needle');
      },
      'needle',
      false,
      () => n >= 1,
      undefined,
      1,
    );
    expect(s.searched).toBe(1);
  });
});
