import { describe, expect, it } from 'vitest';
import type { HistoryRecord } from '../bridge';
import { delay, lastFile, touched } from './replay';

const rec = (at: number, path?: string): HistoryRecord => ({
  at,
  speaker: 'codex',
  kind: path ? 'file' : 'message',
  text: 't',
  ...(path ? { path } : {}),
});

describe('replay', () => {
  const records = [rec(0), rec(100, 'src/a.ts'), rec(60_000), rec(60_500, 'src/b.ts'), rec(61_000, 'src/a.ts')];

  it('scales recorded gaps and clamps long pauses', () => {
    expect(delay(records, 0, 1)).toBe(150);
    expect(delay(records, 1, 1)).toBe(1500);
    expect(delay(records, 2, 2)).toBe(250);
    expect(delay(records, 4, 1)).toBe(150);
  });

  it('lists touched files, most recent first, without repeats', () => {
    expect(touched(records, 0)).toEqual([]);
    expect(touched(records, 3)).toEqual(['src/b.ts', 'src/a.ts']);
    expect(touched(records, 99)).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('finds the latest file step', () => {
    expect(lastFile(records, 0)).toBe(-1);
    expect(lastFile(records, 2)).toBe(1);
  });
});
