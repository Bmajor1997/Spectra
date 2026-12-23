import { describe, expect, it } from 'vitest';
import { readiness } from './readiness';

const clean = { conflicts: 0, changed: 0, runs: [], problems: [], running: 0 };
const state = (i: Partial<Parameters<typeof readiness>[0]>) =>
  Object.fromEntries(readiness({ ...clean, ...i }).map((f) => [f.id, f.state]));

describe('Ready to merge', () => {
  it('says unknown, not yes, when Git could not be read', () => {
    expect(state({ conflicts: null, changed: null })).toMatchObject({ conflicts: 'unknown', changed: 'unknown' });
  });

  it('says unknown, not ready, when no check has run or one is still running', () => {
    expect(state({})).toEqual({ conflicts: 'yes', changed: 'yes', checks: 'unknown', problems: 'yes' });
    expect(state({ runs: [{ result: null }] }).checks).toBe('unknown');
  });

  it('judges by the latest check only, and a stopped check did not pass', () => {
    const run = (exitCode: number | null) => ({ result: { exitCode } }) as Parameters<typeof readiness>[0]['runs'][number];
    expect(state({ runs: [run(0), run(1)] }).checks).toBe('yes');
    expect(state({ runs: [run(1), run(0)] }).checks).toBe('no');
    expect(state({ runs: [run(null)] }).checks).toBe('no');
  });

  it('counts conflicts, uncommitted files, errors and working agents against it', () => {
    expect(state({ conflicts: 1, changed: 2, problems: [{ severity: 'error' }], running: 1 })).toMatchObject({
      conflicts: 'no',
      changed: 'no',
      problems: 'no',
      agents: 'no',
    });
    expect(state({ problems: [{ severity: 'warning' }] }).problems).toBe('yes');
  });
});
