import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckEnded } from '../bridge/types';

let nextRunId = 0;
let on_start: ((runId: number) => void) | null = null;
vi.mock('../bridge', () => ({
  bridge: {
    run_check: async () => {
      const id = ++nextRunId;
      on_start?.(id);
      return id;
    },
    stop_check: async () => {},
  },
}));

const { is_superseded, useDiagnostics } = await import('./diagnostics');
const { useSpectra } = await import('./store');

const ended = (runId: number, path: string, exitCode = 1): CheckEnded => ({
  runId,
  repoId: 'r',
  command: 'tsc',
  exitCode,
  timedOut: false,
  durationMs: 1,
  diagnostics: exitCode ? [{ path, line: 1, column: 1, severity: 'error', message: 'x', code: null }] : [],
  output: '',
  outputTruncated: false,
});

const paths = () =>
  useDiagnostics
    .getState()
    .for_repo('r')
    .map((p) => p.path);
const run = (id: number) =>
  useDiagnostics
    .getState()
    .runs.get('r')
    ?.find((r) => r.runId === id);

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  // A repository with no stars: results are recorded, no star is drawn.
  useSpectra.setState({ repoId: 'r', model: { scene: { repo: { root: '/r' } }, byPath: new Map(), nodes: [] } as never });
  on_start = null;
});
afterEach(() => {
  useSpectra.setState({ repoId: null, model: null });
  vi.unstubAllGlobals();
});

describe('check runs', () => {
  it('ignore results from a run superseded by a newer run of the same command', async () => {
    await useDiagnostics.getState().run_check('tsc');
    const older = nextRunId;
    await useDiagnostics.getState().run_check('tsc');
    const newer = nextRunId;
    useDiagnostics.getState().check_ended(ended(newer, 'new.ts'));
    useDiagnostics.getState().check_ended(ended(older, 'old.ts'));
    expect(paths()).toEqual(['new.ts']);
    expect(run(newer)?.result?.runId).toBe(newer);
  });

  it('keep a result that arrives before the start call returns', async () => {
    on_start = (id) => {
      useDiagnostics.getState().check_ended(ended(id, 'fast.ts'));
    };
    await useDiagnostics.getState().run_check('tsc');
    expect(run(nextRunId)?.result?.runId).toBe(nextRunId);
    expect(paths()).toContain('fast.ts');
  });
});

describe('is_superseded', () => {
  it('marks a result stale once a newer run of the same command has started', async () => {
    await useDiagnostics.getState().run_check('tsc');
    const older = nextRunId;
    expect(is_superseded(ended(older, 'a.ts'))).toBe(false);
    await useDiagnostics.getState().run_check('tsc');
    expect(is_superseded(ended(older, 'a.ts'))).toBe(true);
    expect(is_superseded(ended(nextRunId, 'a.ts'))).toBe(false);
    expect(is_superseded({ ...ended(older, 'a.ts'), command: 'eslint' })).toBe(false);
  });
});

describe('jumping to a line', () => {
  it('leaves a page that covers the source, except when the debugger pauses', async () => {
    const { useShell } = await import('./shell');
    useSpectra.setState({
      model: { scene: { repo: { root: '/r' } }, byPath: new Map([['a.ts', 0]]), nodes: [{ path: 'a.ts', kind: 'file' }] } as never,
      open_source: async () => {},
      select: () => {},
    });
    for (const workspace of ['guardian', 'communication'] as const) {
      useShell.setState({ workspace });
      useDiagnostics.getState().show_at('a.ts', 3, 1, false);
      expect(useShell.getState().workspace).toBe(workspace);
      useDiagnostics.getState().show_at('a.ts', 3, 1);
      expect(useShell.getState().workspace).toBe('explorer');
      expect(useDiagnostics.getState().reveal).toMatchObject({ path: 'a.ts', line: 3 });
    }
  });
});
