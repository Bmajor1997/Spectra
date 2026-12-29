import { describe, expect, it } from 'vitest';
import type { CheckEnded, Diagnostic, Scene } from '../bridge/types';
import { SceneModel } from '../scene/model';
import type { CiReport } from '../bridge/types';
import { merge_check, merge_ci, problems_below, sort_problems, type Problem } from './diagnostics';

const diag = (path: string, severity: Diagnostic['severity'] = 'error', line = 1): Diagnostic => ({
  path,
  line,
  column: 1,
  severity,
  message: `${severity} in ${path}`,
  code: null,
});

const ended = (command: string, diagnostics: Diagnostic[], exitCode: number | null = diagnostics.length ? 1 : 0): CheckEnded => ({
  runId: 1,
  repoId: 'r',
  command,
  exitCode,
  timedOut: false,
  durationMs: 10,
  diagnostics,
  output: '',
  outputTruncated: false,
});

describe('CI results', () => {
  const ci = (sha: string, diagnostics: Diagnostic[], pending = 0): CiReport => ({
    localSha: sha, branch: 'main', incomplete: false, canPoll: false, pull: null, pulls: [], entries: [], workflows: [],
    repo: 'o/r',
    sha,
    changedSince: false,
    total: 3,
    passed: 3 - pending - (diagnostics.length ? 1 : 0),
    pending,
    other: 0,
    jobs: [],
    skipped: 0,
    diagnostics,
  });
  it('clear only what completed CI no longer reports, and leave other sources alone', () => {
    let list = merge_check([], ended('tsc', [diag('local.ts')])).next;
    list = merge_ci(list, ci('a'.repeat(40), [diag('x.rs'), diag('y.rs')])).next;
    expect(list).toHaveLength(3);
    // A new commit, checks still running: x.rs is not reported yet, but nothing is cleared.
    const running = merge_ci(list, ci('b'.repeat(40), [], 1));
    expect(running.cleared).toEqual([]);
    expect(running.next).toHaveLength(3);
    for (const incomplete of [{ incomplete: true }, { skipped: 1 }, { other: 1 }]) {
      expect(merge_ci(list, { ...ci('b'.repeat(40), []), ...incomplete }).next).toEqual(list);
    }
    // All checks done: y.rs still fails, x.rs was fixed and is verified by CI.
    const done = merge_ci(list, ci('c'.repeat(40), [diag('y.rs')]));
    expect(done.cleared).toEqual(['x.rs']);
    expect(done.next.map((p) => `${p.source.kind}:${p.path}`).sort()).toEqual(['check:local.ts', 'ci:y.rs']);
    // No checks at all for the commit proves nothing.
    expect(merge_ci(list, { ...ci('d'.repeat(40), []), total: 0, passed: 0 }).cleared).toEqual([]);
  });
});

describe('check results', () => {
  it('keep two scanner findings on the same line apart by rule', () => {
    const f = (code: string): Diagnostic => ({ ...diag('app.py'), message: 'Possible injection', code, security: true });
    const { next } = merge_check([], ended('semgrep scan --sarif', [f('Semgrep: a'), f('Semgrep: b')]));
    expect(next).toHaveLength(2);
    expect(new Set(next.map((p) => p.id)).size).toBe(2);
    expect(next.every((p) => p.security)).toBe(true);
  });

  it('replace only the same command’s problems and report verified resolutions', () => {
    let list: Problem[] = [];
    list = merge_check(list, ended('tsc', [diag('a.ts'), diag('b.ts')])).next;
    list = merge_check(list, ended('eslint', [diag('a.ts', 'warning')])).next;
    expect(list).toHaveLength(3);
    const { next, cleared } = merge_check(list, ended('tsc', [diag('b.ts', 'error', 4)]));
    expect(cleared).toEqual(['a.ts']);
    expect(next.map((p) => `${p.source.kind === 'check' && p.source.command}:${p.path}:${p.line}`).sort()).toEqual([
      'eslint:a.ts:1',
      'tsc:b.ts:4',
    ]);
  });

  it('clears an error that became only a security finding: that has its own mark', () => {
    const list = merge_check([], ended('scan', [diag('a.py')])).next;
    expect(merge_check(list, ended('scan', [{ ...diag('a.py'), security: true }])).cleared).toEqual(['a.py']);
  });

  it('keeps known errors when verification fails before locating files', () => {
    const list = merge_check([], ended('tsc', [diag('a.ts')])).next;
    expect(merge_check(list, ended('tsc', [], 2))).toEqual({ next: list, cleared: [] });
    expect(merge_check(list, ended('tsc', [], 0))).toEqual({ next: [], cleared: ['a.ts'] });
  });

  it('keeps missing problems and updates observed problems after partial capture', () => {
    const list = merge_check([], ended('tsc', [diag('a.ts'), diag('b.ts')])).next;
    const result = merge_check(list, {...ended('tsc', [diag('b.ts'), diag('c.ts')]), diagnosticsIncomplete: true});
    expect(result.next.map(p => p.path)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(result.cleared).toEqual([]);
  });

  it('a stopped run proves nothing and keeps what was known', () => {
    const list = merge_check([], ended('tsc', [diag('a.ts')])).next;
    const r = merge_check(list, ended('tsc', [], null));
    expect(r.next).toBe(list);
    expect(r.cleared).toEqual([]);
  });

  it('sorts errors first, then by location', () => {
    const list = merge_check([], ended('x', [diag('b.ts', 'warning'), diag('b.ts', 'error', 9), diag('a.ts', 'error', 3)])).next;
    expect(sort_problems(list).map((p) => `${p.severity}:${p.path}:${p.line}`)).toEqual(['error:a.ts:3', 'error:b.ts:9', 'warning:b.ts:1']);
  });
});

describe('problems below folders', () => {
  // root ─ src ─ deep ─ a.ts
  //            └ b.ts
  const node = (i: number, parent: number | null, path: string, kind: string, children: number[]) => ({
    id: i.toString(16).padStart(16, '0'),
    parent,
    name: path.split('/').pop() || 'r',
    path,
    kind,
    depth: path ? path.split('/').length : 0,
    size: 1,
    files: 0,
    descendants: 0,
    children,
    pos: [i, 0, 0],
    changedBelow: 0,
    isSymlink: false,
  });
  const model = new SceneModel({
    schema: 1,
    repo: { name: 'r', root: '/r', isGit: false, branch: null, head: null, worktrees: [] },
    nodes: [
      node(0, null, '', 'root', [1]),
      node(1, 0, 'src', 'dir', [2, 4]),
      node(2, 1, 'src/deep', 'dir', [3]),
      node(3, 2, 'src/deep/a.ts', 'file', []),
      node(4, 1, 'src/b.ts', 'file', []),
    ],
    unindexedChanges: [],
    stats: { dirs: 2, files: 2, maxDepth: 3, changed: 0, truncated: false, radius: 5, indexMs: 0, layoutMs: 0 },
  } as unknown as Scene);

  it('marks every ancestor with the worst severity below it', () => {
    const list = merge_check(
      [],
      ended('x', [diag('src/b.ts', 'warning'), diag('src/deep/a.ts', 'error'), diag('src/deep/a.ts', 'note')]),
    ).next;
    const below = problems_below(model, list);
    expect([...below.entries()].sort()).toEqual([
      [0, 'error'],
      [1, 'error'],
      [2, 'error'],
    ]);
    const warnOnly = problems_below(model, merge_check([], ended('x', [diag('src/b.ts', 'warning')])).next);
    expect([...warnOnly.entries()].sort()).toEqual([
      [0, 'warning'],
      [1, 'warning'],
    ]);
  });
});
