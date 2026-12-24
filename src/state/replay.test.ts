import { describe, expect, it } from 'vitest';
import type { HistoryRecord } from '../bridge';
import { step_delay, last_file, named_files } from './replay';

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
    expect(step_delay(records, 0, 1)).toBe(150);
    expect(step_delay(records, 1, 1)).toBe(1500);
    expect(step_delay(records, 2, 2)).toBe(250);
    expect(step_delay(records, 4, 1)).toBe(150);
  });

  it('lists touched files, most recent first, without repeats', () => {
    expect(named_files(records, 0)).toEqual([]);
    expect(named_files(records, 3)).toEqual(['src/b.ts', 'src/a.ts']);
    expect(named_files(records, 99)).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('finds the latest file step', () => {
    expect(last_file(records, 0)).toBe(-1);
    expect(last_file(records, 2)).toBe(1);
  });
});
