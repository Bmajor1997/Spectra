import { beforeEach, describe, expect, it } from 'vitest';
import { classify, diffLines, previousText, trim, useGenesis, visible, type Change } from './genesis';

const change = (id: number, path: string, kind: Change['kind'], text: string | null): Change => ({
  id,
  at: id,
  repoId: 'r1',
  path,
  folder: false,
  kind,
  by: null,
  text,
});

describe('Editor Genesis', () => {
  beforeEach(() => useGenesis.setState({ changes: [], pausedAt: null, selected: null }));

  it('classifies presence before and after a rescan', () => {
    expect(classify(false, true)).toBe('created');
    expect(classify(true, false)).toBe('deleted');
    expect(classify(true, true)).toBe('modified');
    expect(classify(false, false)).toBeNull();
  });

  it('diffs lines and refuses inputs too large to compare', () => {
    expect(diffLines('a\nb\nc', 'a\nB\nc')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'del', text: 'b' },
      { kind: 'add', text: 'B' },
      { kind: 'same', text: 'c' },
    ]);
    expect(diffLines('x\n'.repeat(3000), 'y')).toBeNull();
  });

  it('finds the previous captured version of the same file', () => {
    const changes = [change(3, 'a', 'modified', 'v3'), change(2, 'b', 'modified', 'b'), change(1, 'a', 'created', 'v1')];
    expect(previousText(changes, changes[0])).toEqual({ text: 'v1' });
    expect(previousText(changes, changes[2])).toBeUndefined();
    const again = [change(5, 'a', 'created', 'new'), change(4, 'a', 'deleted', null)];
    expect(previousText(again, again[0])).toBe('deleted');
    const uncaptured = [change(7, 'a', 'modified', 'v7'), change(6, 'a', 'modified', null)];
    expect(previousText(uncaptured, uncaptured[0])).toBe('missing');
  });

  it('pauses the feed without dropping new changes, then returns to live', () => {
    const g = useGenesis.getState();
    g.add([{ at: 1, repoId: 'r1', path: 'a', folder: false, kind: 'created', by: null, text: 'x' }]);
    g.setPaused(true);
    g.add([{ at: 2, repoId: 'r1', path: 'b', folder: false, kind: 'created', by: null, text: 'y' }]);
    let s = useGenesis.getState();
    expect(s.changes).toHaveLength(2);
    expect(visible(s.changes, s.pausedAt).map((c) => c.path)).toEqual(['a']);
    g.setPaused(false);
    s = useGenesis.getState();
    expect(visible(s.changes, s.pausedAt).map((c) => c.path)).toEqual(['b', 'a']);
    // Inspecting a change pauses the feed.
    g.select(s.changes[1].id);
    expect(useGenesis.getState().pausedAt).not.toBeNull();
  });

  it('releases the oldest captured text past the memory budget', () => {
    const big = 'x'.repeat(4_000_000);
    const out = trim([change(2, 'a', 'modified', big), change(1, 'b', 'modified', big)]);
    expect(out[0].text).toBe(big);
    expect(out[1].text).toBeNull();
    expect(out[1].note).toMatch(/released/);
  });
});
