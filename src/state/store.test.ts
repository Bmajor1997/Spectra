import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenedRepository, Scene, SourceFile } from '../bridge/types';
import { useSpectra } from './store';

function repo(repoId: string, files: string[]): OpenedRepository {
  const nodes = [
    { id: '0'.repeat(16), parent: null, name: repoId, path: '', kind: 'root', depth: 0, size: 0, files: files.length,
      descendants: files.length, children: files.map((_, i) => i + 1), pos: [0, 0, 0], changedBelow: 0, isSymlink: false },
    ...files.map((p, i) => ({ id: (i + 1).toString(16).padStart(16, '0'), parent: 0, name: p, path: p, kind: 'file',
      depth: 1, size: 1, files: 0, descendants: 0, children: [], pos: [i + 1, 0, 0], changedBelow: 0, isSymlink: false })),
  ];
  const scene = {
    schema: 1,
    repo: { name: repoId, root: `/${repoId}`, isGit: false, branch: null, head: null, worktrees: [] },
    nodes,
    unindexedChanges: [],
    stats: { dirs: 0, files: files.length, maxDepth: 1, changed: 0, truncated: false, radius: 5, indexMs: 0, layoutMs: 0 },
  } as unknown as Scene;
  return { repoId, scene };
}

function deferred() {
  let resolve!: (f: SourceFile) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<SourceFile>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

const file = (path: string, text: string): SourceFile => ({ path, size: text.length, binary: false, truncated: false, text });

describe('repository open', () => {
  it('does not queue a camera flight, so a restored camera pose is kept', () => {
    useSpectra.getState().setRepository(repo('a', ['x.ts']));
    expect(useSpectra.getState().camera).toBeNull();
    useSpectra.getState().overview();
    expect(useSpectra.getState().camera?.kind).toBe('overview');
  });
});

function deferredRepo() {
  let resolve!: (r: OpenedRepository | null) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<OpenedRepository | null>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

describe('overlapping repository opens', () => {
  it('a slower earlier open does not replace the latest selection', async () => {
    const slow = deferredRepo();
    const first = useSpectra.getState().openRepository(slow.promise);
    const second = useSpectra.getState().openRepository(Promise.resolve(repo('latest', ['a.ts'])));
    await second;
    expect(useSpectra.getState().loading).toBe(false);
    slow.resolve(repo('older', ['b.ts']));
    await first;
    expect(useSpectra.getState().repoId).toBe('latest');
    expect(useSpectra.getState().loading).toBe(false);
  });

  it('a stale failure or completion does not touch the current open', async () => {
    useSpectra.getState().setError(null);
    const slow = deferredRepo();
    const latest = deferredRepo();
    const first = useSpectra.getState().openRepository(slow.promise);
    const second = useSpectra.getState().openRepository(latest.promise);
    slow.reject(new Error('stale'));
    await first;
    expect(useSpectra.getState().error).toBeNull();
    expect(useSpectra.getState().loading).toBe(true);
    latest.resolve(repo('current', ['c.ts']));
    await second;
    expect(useSpectra.getState().repoId).toBe('current');
    expect(useSpectra.getState().loading).toBe(false);
  });

  it('a replayed open of the same request still applies its result', async () => {
    const shared = deferredRepo();
    const first = useSpectra.getState().openRepository(shared.promise);
    const second = useSpectra.getState().openRepository(shared.promise);
    shared.resolve(repo('initial', ['i.ts']));
    await Promise.all([first, second]);
    expect(useSpectra.getState().repoId).toBe('initial');
    expect(useSpectra.getState().loading).toBe(false);
  });

  it('the latest open reports its own error', async () => {
    await useSpectra.getState().openRepository(Promise.reject(new Error('denied')));
    expect(useSpectra.getState().error).toBe('denied');
    expect(useSpectra.getState().loading).toBe(false);
  });
});

describe('source loading', () => {
  beforeEach(() => useSpectra.getState().setRepository(repo('a', ['x.ts', 'y.ts'])));

  it('applies the result of the current request', async () => {
    await useSpectra.getState().openSource(1, async (_r, p) => file(p, 'ok'));
    expect(useSpectra.getState().source?.file?.text).toBe('ok');
  });

  it('a late error does not reopen a panel the user closed', async () => {
    const d = deferred();
    const pending = useSpectra.getState().openSource(1, () => d.promise);
    useSpectra.getState().setSource(null);
    d.reject(new Error('boom'));
    await pending;
    expect(useSpectra.getState().source).toBeNull();
  });

  it('a late result for an older file does not replace a newer one', async () => {
    const slow = deferred();
    const first = useSpectra.getState().openSource(1, () => slow.promise);
    await useSpectra.getState().openSource(2, async (_r, p) => file(p, 'newer'));
    slow.resolve(file('x.ts', 'older'));
    await first;
    expect(useSpectra.getState().source?.path).toBe('y.ts');
    expect(useSpectra.getState().source?.file?.text).toBe('newer');
  });

  it('a late result from another repository is ignored even for the same path', async () => {
    const slow = deferred();
    const first = useSpectra.getState().openSource(1, () => slow.promise);
    useSpectra.getState().setRepository(repo('b', ['x.ts']));
    const second = deferred();
    const p2 = useSpectra.getState().openSource(1, () => second.promise);
    slow.resolve(file('x.ts', 'from repo a'));
    await first;
    expect(useSpectra.getState().source?.file).toBeNull();
    second.resolve(file('x.ts', 'from repo b'));
    await p2;
    expect(useSpectra.getState().source?.repoId).toBe('b');
    expect(useSpectra.getState().source?.file?.text).toBe('from repo b');
  });
});
