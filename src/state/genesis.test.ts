import { beforeEach, describe, expect, it } from 'vitest';
import type { GenesisRecord } from '../bridge';
import { ATTRIBUTION_MS, likely_author, needs_rescan, visible_records, changes_structure, useGenesis } from './genesis';

const rec = (seq: number, path: string, at = 100_000, extra: Partial<GenesisRecord> = {}): GenesisRecord => ({
  seq,
  at,
  kind: 'modified',
  path,
  from: null,
  dir: false,
  size: 1,
  version: seq,
  previous: null,
  note: null,
  ...extra,
});

describe('attribution', () => {
  const at = 100_000;
  it('names the latest writer Spectra saw report the file before the change', () => {
    const touches = [
      { path: 'src/a.ts', who: 'Codex · CX-01', at: at - 20_000 },
      { path: 'src/a.ts', who: 'Claude Code · CL-01', at: at - 1_000 },
      { path: 'src/b.ts', who: 'You, saved in Spectra', at: at - 500 },
    ];
    expect(likely_author(rec(1, 'src/a.ts', at), touches)).toBe('Claude Code · CL-01');
  });
  it('names no one when the report is too old, about another file or far after the change', () => {
    expect(likely_author(rec(1, 'src/a.ts', at), [{ path: 'src/a.ts', who: 'x', at: at - ATTRIBUTION_MS - 1 }])).toBeNull();
    expect(likely_author(rec(1, 'src/a.ts', at), [{ path: 'src/ab.ts', who: 'x', at }])).toBeNull();
    expect(likely_author(rec(1, 'src/a.ts', at), [{ path: 'src/a.ts', who: 'x', at: at + 10_000 }])).toBeNull();
  });
  it('matches a rename by either name and a folder by the files inside it', () => {
    const touches = [{ path: 'old.ts', who: 'Codex · CX-01', at }];
    expect(likely_author(rec(1, 'new.ts', at, { kind: 'renamed', from: 'old.ts' }), touches)).toBe('Codex · CX-01');
    const inside = [{ path: 'lib/x/y.ts', who: 'Claude Code · CL-02', at }];
    expect(likely_author(rec(2, 'lib/x', at, { kind: 'created', dir: true }), inside)).toBe('Claude Code · CL-02');
  });
});

describe('live view', () => {
  beforeEach(() => useGenesis.setState({ repos: {}, selected: null }));
  it('holds still while paused, counts what waits, and catches up on Return to Live', () => {
    const g = useGenesis.getState();
    g.receive({ repoId: 'r', records: [rec(1, 'a'), rec(2, 'b')], watched: 2, truncated: false });
    g.pause('r');
    g.receive({ repoId: 'r', records: [rec(3, 'c'), rec(4, 'd')], watched: 4, truncated: false });
    let view = visible_records(useGenesis.getState().repos.r);
    expect(view.records.map((r) => r.seq)).toEqual([1, 2]);
    expect(view.waiting).toBe(2);
    g.select(1);
    g.live('r');
    view = visible_records(useGenesis.getState().repos.r);
    expect(view.records.map((r) => r.seq)).toEqual([1, 2, 3, 4]);
    expect(useGenesis.getState().selected).toBeNull();
  });
  it('shows a change once when a live batch repeats the snapshot', () => {
    const g = useGenesis.getState();
    g.pause('r');
    g.receive({ repoId: 'r', records: [rec(1, 'a'), rec(2, 'b')], watched: 2, truncated: false });
    g.receive({ repoId: 'r', records: [rec(2, 'b'), rec(3, 'c')], watched: 3, truncated: false });
    expect(visible_records(useGenesis.getState().repos.r).waiting).toBe(3);
    g.live('r');
    expect(visible_records(useGenesis.getState().repos.r).records.map((r) => r.seq)).toEqual([1, 2, 3]);
  });
  it('drops a repository’s records when its history is cleared, and only that repository’s', () => {
    const g = useGenesis.getState();
    g.receive({ repoId: 'r', records: [rec(1, 'a')], watched: 1, truncated: false });
    g.receive({ repoId: 'other', records: [rec(1, 'x')], watched: 1, truncated: false });
    g.pause('r');
    g.select(1);
    g.cleared('r');
    const s = useGenesis.getState();
    expect(visible_records(s.repos.r)).toEqual({ records: [], waiting: 0 });
    expect(s.repos.other.records).toHaveLength(1);
    expect(s.selected).toBeNull();
  });
  it('rescans the explorer only when the structure changed', () => {
    expect(changes_structure([rec(1, 'a')])).toBe(false);
    expect(changes_structure([rec(1, 'a'), rec(2, 'b', 1, { kind: 'created' })])).toBe(true);
  });
  it('leaves the rescan to the operating-system watcher while it watches the repository', () => {
    const created = [rec(1, 'b', 1, { kind: 'created' })];
    expect(needs_rescan(created, 'on')).toBe(false);
    expect(needs_rescan(created, 'failed')).toBe(true);
    expect(needs_rescan(created, 'off')).toBe(true);
    expect(needs_rescan([rec(1, 'a')], 'off')).toBe(false);
  });
});
