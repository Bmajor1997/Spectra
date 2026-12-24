import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenedRepository, Scene, SourceFile } from '../bridge/types';
import { useSpectra, with_tab } from './store';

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

const file = (path: string, text: string): SourceFile => ({ path, size: text.length, binary: false, truncated: false, text, version: 'v', editable: true });

describe('repository open', () => {
  it('does not queue a camera flight, so a restored camera pose is kept', () => {
    useSpectra.getState().set_repository(repo('a', ['x.ts']));
    expect(useSpectra.getState().camera).toBeNull();
    useSpectra.getState().overview();
    expect(useSpectra.getState().camera?.kind).toBe('overview');
  });
});

describe('an item number from before a rescan', () => {
  it('goes nowhere when the repository has fewer items now', () => {
    const st = useSpectra.getState;
    st().set_repository(repo('a', ['x.ts', 'y.ts']));
    st().set_repository(repo('a', ['x.ts']), true);
    st().select(1);
    const before = st().camera;
    expect(() => st().focus_node(2)).not.toThrow();
    expect(st().camera).toBe(before);
    expect(st().selected).toBe(1);
    st().select(2);
    expect(st().selected).toBeNull();
    st().hover(2);
    expect(st().hovered).toBeNull();
  });
});

function deferred_repo() {
  let resolve!: (r: OpenedRepository | null) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<OpenedRepository | null>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

describe('overlapping repository opens', () => {
  it('a slower earlier open does not replace the latest selection', async () => {
    const slow = deferred_repo();
    const first = useSpectra.getState().open_repository(slow.promise);
    const second = useSpectra.getState().open_repository(Promise.resolve(repo('latest', ['a.ts'])));
    await second;
    expect(useSpectra.getState().loading).toBe(false);
    slow.resolve(repo('older', ['b.ts']));
    await first;
    expect(useSpectra.getState().repoId).toBe('latest');
    expect(useSpectra.getState().loading).toBe(false);
  });

  it('a stale failure or completion does not touch the current open', async () => {
    useSpectra.getState().set_error(null);
    const slow = deferred_repo();
    const latest = deferred_repo();
    const first = useSpectra.getState().open_repository(slow.promise);
    const second = useSpectra.getState().open_repository(latest.promise);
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
    const shared = deferred_repo();
    const first = useSpectra.getState().open_repository(shared.promise);
    const second = useSpectra.getState().open_repository(shared.promise);
    shared.resolve(repo('initial', ['i.ts']));
    await Promise.all([first, second]);
    expect(useSpectra.getState().repoId).toBe('initial');
    expect(useSpectra.getState().loading).toBe(false);
  });

  it('the latest open reports its own error', async () => {
    await useSpectra.getState().open_repository(Promise.reject(new Error('denied')));
    expect(useSpectra.getState().error).toBe('denied');
    expect(useSpectra.getState().loading).toBe(false);
  });
});

describe('source loading', () => {
  beforeEach(() => useSpectra.getState().set_repository(repo('a', ['x.ts', 'y.ts'])));

  it('shows what changed only until the file is opened again or closed', async () => {
    const open = () => useSpectra.getState().open_source(1, async (_r, p) => file(p, 'ok'));
    await open();
    useSpectra.getState().compare('x.ts');
    await open(); // already open: a problem's line is in its text
    expect(useSpectra.getState().comparing).toBeNull();
    useSpectra.getState().compare('x.ts');
    useSpectra.getState().set_source(null);
    expect(useSpectra.getState().comparing).toBeNull();
  });

  it('applies the result of the current request', async () => {
    await useSpectra.getState().open_source(1, async (_r, p) => file(p, 'ok'));
    expect(useSpectra.getState().source?.file?.text).toBe('ok');
  });

  it('reopening the open file keeps its panel (and any unsaved edits)', async () => {
    await useSpectra.getState().open_source(1, async (_r, p) => file(p, 'first'));
    const before = useSpectra.getState().source;
    await useSpectra.getState().open_source(1, async (_r, p) => file(p, 'second'));
    expect(useSpectra.getState().source).toBe(before);
  });

  it('refreshes Git metadata without dropping active or side-by-side editors', async () => {
    const state = useSpectra.getState();
    await state.open_source(1, async (_r, p) => file(p, 'left'));
    state.keep_beside();
    await state.open_source(2, async (_r, p) => file(p, 'right'));
    const { source, beside } = useSpectra.getState();
    const scan = repo('a', ['y.ts', 'x.ts']);
    scan.scene.repo.branch = 'new-branch';
    await state.open_repository(Promise.resolve(scan), true);
    expect(useSpectra.getState().source).toBe(source);
    expect(useSpectra.getState().beside).toBe(beside);
    expect(useSpectra.getState().model?.scene.repo.branch).toBe('new-branch');
    state.set_repository(repo('other', ['x.ts']));
    expect(useSpectra.getState().source).toBeNull();
    expect(useSpectra.getState().beside).toEqual([]);
  });

  it('a file kept open beside is not opened a second time', async () => {
    await useSpectra.getState().open_source(1, async (_r, p) => file(p, 'kept'));
    useSpectra.getState().keep_beside();
    await useSpectra.getState().open_source(1, async (_r, p) => file(p, 'again'));
    expect(useSpectra.getState().source).toBeNull();
    expect(useSpectra.getState().beside.map((b) => b.path)).toEqual(['x.ts']);
  });

  it('a late error does not reopen a panel the user closed', async () => {
    const d = deferred();
    const pending = useSpectra.getState().open_source(1, () => d.promise);
    useSpectra.getState().set_source(null);
    d.reject(new Error('boom'));
    await pending;
    expect(useSpectra.getState().source).toBeNull();
  });

  it('a late result for an older file does not replace a newer one', async () => {
    const slow = deferred();
    const first = useSpectra.getState().open_source(1, () => slow.promise);
    await useSpectra.getState().open_source(2, async (_r, p) => file(p, 'newer'));
    slow.resolve(file('x.ts', 'older'));
    await first;
    expect(useSpectra.getState().source?.path).toBe('y.ts');
    expect(useSpectra.getState().source?.file?.text).toBe('newer');
  });

  it('a late result from another repository is ignored even for the same path', async () => {
    const slow = deferred();
    const first = useSpectra.getState().open_source(1, () => slow.promise);
    useSpectra.getState().set_repository(repo('b', ['x.ts']));
    const second = deferred();
    const p2 = useSpectra.getState().open_source(1, () => second.promise);
    slow.resolve(file('x.ts', 'from repo a'));
    await first;
    expect(useSpectra.getState().source?.file).toBeNull();
    second.resolve(file('x.ts', 'from repo b'));
    await p2;
    expect(useSpectra.getState().source?.repoId).toBe('b');
    expect(useSpectra.getState().source?.file?.text).toBe('from repo b');
  });
});

describe('per-repository view state', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, String(v)),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
      key: (i: number) => [...data.keys()][i] ?? null,
      get length() {
        return data.size;
      },
    } as Storage;
  });

  it.each([
    ['folders that are no list', '{"focus":"","selected":"x.ts","expanded":5}', 1],
    ['a list with other things in it', '{"focus":3,"selected":"x.ts","expanded":[null,{},"gone"]}', 1],
    ['nothing', 'null', null],
    ['no object', '7', null],
    ['no JSON', '{', null],
  ])('opens a repository whose saved view holds %s', async (_, saved, selected) => {
    localStorage.setItem('spectra.view.v1:/damaged', saved);
    await useSpectra.getState().open_repository(Promise.resolve(repo('damaged', ['x.ts'])));
    expect(useSpectra.getState()).toMatchObject({ repoId: 'damaged', error: null, focus: 0, selected, mode: 'focus' });
  });

  it('restores the selected file when a repository is reopened', () => {
    useSpectra.getState().set_repository(repo('view1', ['x.ts', 'y.ts']));
    useSpectra.getState().focus_node(2);
    useSpectra.getState().set_repository(repo('view2', ['z.ts']));
    expect(useSpectra.getState().selected).toBeNull();
    useSpectra.getState().set_repository(repo('view1', ['x.ts', 'y.ts']));
    expect(useSpectra.getState().selected).toBe(2);
    expect(useSpectra.getState().focus).toBe(0);
    expect(useSpectra.getState().camera).toBeNull();
  });

  it('ignores a remembered path that no longer exists, and corrupt storage', () => {
    useSpectra.getState().set_repository(repo('view3', ['gone.ts']));
    useSpectra.getState().focus_node(1);
    useSpectra.getState().set_repository(repo('view3', ['other.ts']));
    expect(useSpectra.getState().selected).toBeNull();
    localStorage.setItem('spectra.view.v1:/view3', '{not json');
    useSpectra.getState().set_repository(repo('view3', ['other.ts']));
    expect(useSpectra.getState().focus).toBe(0);
  });
});

describe('per-repository mode and expanded folders', () => {
  it('are remembered with the repository and ignored when invalid', () => {
    const data = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, String(v)),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
      key: () => null,
      length: 0,
    } as Storage;
    useSpectra.getState().set_repository(repo('modes', ['x.ts']));
    expect(useSpectra.getState().mode).toBe('focus');
    useSpectra.getState().set_mode('universe');
    useSpectra.getState().toggle_expanded(1); // a file: ignored
    useSpectra.getState().toggle_expanded(0);
    expect([...useSpectra.getState().expanded]).toEqual([0]);
    useSpectra.getState().set_repository(repo('other', ['y.ts']));
    expect(useSpectra.getState().mode).toBe('focus');
    useSpectra.getState().set_repository(repo('modes', ['x.ts']));
    expect(useSpectra.getState().mode).toBe('universe');
    expect([...useSpectra.getState().expanded]).toEqual([0]);
    data.set('spectra.view.v1:/modes', JSON.stringify({ focus: '', selected: null, mode: 'warp', expanded: ['nope'] }));
    useSpectra.getState().set_repository(repo('modes', ['x.ts']));
    expect(useSpectra.getState().mode).toBe('focus');
    expect(useSpectra.getState().expanded.size).toBe(0);
  });

  it('activity for unknown paths is ignored and is cleared on repository change', () => {
    useSpectra.getState().set_repository(repo('act', ['x.ts']));
    useSpectra.getState().record_activity('missing.ts', 'error');
    expect(useSpectra.getState().activity.problems()).toEqual([]);
    useSpectra.getState().record_activity('x.ts', 'error');
    expect(useSpectra.getState().activity.problems()).toEqual([{ node: 1, kind: 'error' }]);
    useSpectra.getState().set_repository(repo('act2', ['x.ts']));
    expect(useSpectra.getState().activity.problems()).toEqual([]);
  });
});

describe('side-by-side source panels', () => {
  it('keeps every pinned file beside the active one and resets with the repository', async () => {
    useSpectra.getState().set_repository(repo('panels', ['a.ts', 'b.ts', 'c.ts', 'd.ts']));
    for (const [i, p] of [[1, 'a.ts'], [2, 'b.ts'], [3, 'c.ts']] as const) {
      await useSpectra.getState().open_source(i, async () => file(p, p));
      useSpectra.getState().keep_beside();
    }
    expect(useSpectra.getState().beside.map((b) => b.path)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(useSpectra.getState().source).toBeNull();
    useSpectra.getState().close_beside('b.ts');
    expect(useSpectra.getState().beside.map((b) => b.path)).toEqual(['a.ts','c.ts']);
    useSpectra.getState().set_repository(repo('panels2', ['x.ts']));
    expect(useSpectra.getState().beside).toEqual([]);
  });
});

describe('with_tab', () => {
  const many = Array.from({ length: 12 }, (_, i) => `f${i}.ts`);
  it('puts the file first and drops the oldest tab past twelve', () => {
    const next = with_tab(many, 'new.ts', () => false);
    expect(next).toHaveLength(12);
    expect(next[0]).toBe('new.ts');
    expect(next).not.toContain('f11.ts');
  });
  it('never drops a tab with unsaved edits', () => {
    const next = with_tab(many, 'new.ts', (t) => t === 'f11.ts');
    expect(next).toContain('f11.ts');
    expect(next).not.toContain('f10.ts');
    const all = with_tab(many, 'new.ts', () => true);
    expect(all).toHaveLength(13);
  });
});
