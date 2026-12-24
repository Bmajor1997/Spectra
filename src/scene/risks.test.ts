import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Scan } from '../bridge';
import { LEVELS, type Level } from '../guardian/center';
import { findings_of, type Incident } from '../guardian/incidents';
import { RiskLights } from '../render/shaders/risk';
import { filter_risks, drawn_of } from '../state/lens';
import { merge_scans } from '../state/risks';
import { risks_at, state_at } from '../state/playback';
import type { TimelineEntry } from '../bridge';
import { pulse, security } from '../theme';
import { SceneModel } from './model';
import { by_worst, counts_text, file_at, join_labels, label_of, node_at, risk_marks, risks_in, count_risks } from './risks';

const node = (path: string, parent: number | null, depth: number, kind = 'file') => ({
  id: path || '.',
  name: path.split('/').pop() || 'demo',
  path,
  kind,
  parent,
  depth,
  size: 1,
  files: 1,
  isSymlink: false,
  change: null,
  changedBelow: 0,
  pos: [depth, 0, 0],
});
const model = new SceneModel({
  repo: { root: '/demo', name: 'demo', isGit: true, worktrees: [] },
  nodes: [
    node('', null, 0, 'root'),
    node('src', 0, 1, 'dir'),
    node('src/a.ts', 1, 2),
    node('src/lib', 1, 2, 'dir'),
    node('src/lib/b.ts', 3, 3),
    node('src/lib/c.ts', 3, 3),
    node('srcs.ts', 0, 1),
  ],
  stats: { radius: 10, changed: 0, files: 4 },
} as never);
const at = (p: string) => model.byPath.get(p)!;
const risk = (id: string, severity: Level, ...changed: string[]): Incident => ({
  id,
  kind: 'finding',
  complete: true,
  severity,
  since: 1,
  title: id,
  why: [],
  session: null,
  running: [],
  run: null,
  changed,
  outside: [],
  events: [],
});
const show = (...paths: string[]) => (n: number) => paths.includes(model.nodes[n].path);
const all = () => true;

describe('where a risk is marked', () => {
  const list = [
    risk('one', 'critical', 'src/lib/b.ts'),
    risk('two', 'low', 'src/lib/b.ts', 'src/lib/c.ts'),
    risk('three', 'high', 'src/a.ts'),
  ];
  it('on the file itself while it is drawn', () => {
    const marks = risk_marks(model, list, all);
    expect(marks.map((m) => [model.nodes[m.node].path, m.direct, m.worst, m.ids.length])).toEqual([
      ['src/lib/b.ts', true, 'critical', 2],
      ['src/a.ts', true, 'high', 1],
      ['src/lib/c.ts', true, 'low', 1],
    ]);
  });
  it('else on the nearest folder that is, once for each risk, and never on both', () => {
    const marks = risk_marks(model, list, show('', 'src', 'src/a.ts', 'src/lib'));
    expect(marks.map((m) => [model.nodes[m.node].path, m.direct, m.counts])).toEqual([
      ['src/lib', false, { low: 1, moderate: 0, high: 0, critical: 1 }],
      ['src/a.ts', true, { low: 0, moderate: 0, high: 1, critical: 0 }],
    ]);
    const [whole] = risk_marks(model, list, show(''));
    expect([whole.node, whole.direct, whole.ids]).toEqual([0, false, ['one', 'three', 'two']]);
  });
  it('is found for a file that is gone, and not made up for a risk without one', () => {
    expect(node_at(model, 'src/lib/gone/x.ts')).toBe(at('src/lib'));
    expect(node_at(model, 'elsewhere.lock')).toBe(0);
    expect(risk_marks(model, [risk('talk-1', 'high')], all)).toEqual([]);
    expect(risk_marks(model, [{ ...risk('x', 'high'), changed: null }], all)).toEqual([]);
  });
  it('a folder counts what is inside it, not what only starts with its name', () => {
    const more = [...list, risk('four', 'low', 'srcs.ts')];
    expect(risks_in(model, more, at('src')).map((r) => r.id)).toEqual(['one', 'two', 'three']);
    expect(risks_in(model, more, 0)).toHaveLength(4);
  });
  it('goes down to the next severity, and away, only as risks are resolved', () => {
    const worst = (l: Incident[]) => risk_marks(model, l, all).find((m) => m.node === at('src/lib/b.ts'))?.worst;
    expect([worst(list), worst(list.slice(1)), worst(list.slice(2))]).toEqual(['critical', 'low', undefined]);
  });
});

describe('what labels say', () => {
  const m = (direct: boolean, ...r: Incident[]) => ({ ...count_risks(r)!, direct });
  it('always names the severity, and never calls a folder vulnerable', () => {
    for (const l of LEVELS) {
      const word = l[0].toUpperCase() + l.slice(1);
      expect(label_of(m(true, risk('a', l)), true)).toBe(`Security Risk: ${word}`);
      expect(label_of(m(true, risk('a', l)), false)).toBe(`${word} Risk`);
    }
    const inside = m(false, risk('a', 'low'), risk('b', 'critical'), risk('b', 'critical'));
    expect(label_of(inside, true)).toBe('2 unresolved risks inside · Critical');
    expect(label_of(inside, false)).toBe('2 risks · Critical');
    expect(label_of(inside, false, 3)).toBe('2 risks in 3 places · Critical');
    expect(counts_text(inside.counts)).toBe('1 critical, 1 low');
  });
  it('the worst comes first, then the longest open', () => {
    const list = [risk('b', 'low'), { ...risk('c', 'high'), since: null }, { ...risk('d', 'high'), since: 5 }, risk('a', 'high')];
    expect(list.sort(by_worst).map((r) => r.id)).toEqual(['a', 'd', 'c', 'b']);
  });
});

describe('beacons close together', () => {
  const limit = pulse.joinPx;
  const spots = (gap: number) => [1, 2, 3].map((node, i) => ({ node, x: i * gap, y: 0 }));
  it('are one at the worst, and part only well apart, so that they do not flicker', () => {
    const joined = join_labels(spots(10), new Map(), limit);
    expect([...joined.values()]).toEqual([1, 1, 1]);
    const between = (limit.near + limit.far) / 2;
    const two = spots(between).slice(0, 2);
    expect(join_labels(two, joined, limit).get(2)).toBe(1);
    expect(join_labels(two, new Map(), limit).get(2)).toBe(2);
    expect(join_labels(spots(limit.far + 1), joined, limit).get(2)).toBe(2);
  });
});

describe('the pulse', () => {
  const paths = ['a', 'b'];
  const node_of = (p: string) => (paths.includes(p) ? paths.indexOf(p) : undefined);
  const mark = (path: string, worst: Level) => ({ path, node: 0, worst });
  it('starts at a detection, goes on through changes elsewhere, and changes smoothly', () => {
    const lights = new RiskLights();
    const out = new Float32Array(8);
    lights.set([mark('a', 'low')], 10, out, node_of);
    expect([...out.slice(0, 4)]).toEqual([0, 1, 10, 10]);
    lights.set([mark('a', 'low'), mark('b', 'high')], 20, out, node_of);
    expect([...out]).toEqual([0, 1, 10, 10, 0, 3, 20, 20]);
    lights.set([mark('a', 'critical')], 30, out, node_of);
    expect([...out]).toEqual([1, 4, 30, 10, 3, 0, 30, 20]);
    // Back to its own colour, and forgotten.
    lights.set([mark('a', 'critical')], 40, out, node_of);
    expect([...out.slice(4)]).toEqual([0, 0, 0, 0]);
  });
  it('goes on when a rescan numbers the stars anew', () => {
    const lights = new RiskLights();
    lights.set([mark('b', 'high')], 5, new Float32Array(8), node_of);
    const out = new Float32Array(8);
    lights.set([mark('b', 'high')], 9, out, (p) => (p === 'b' ? 0 : undefined));
    expect([...out.slice(0, 4)]).toEqual([0, 3, 5, 5]);
  });
  it('is brighter and quicker the more serious, never dark between beats, and the same red in both sheets', () => {
    const by = LEVELS.map((l) => security[l]);
    expect(by.map((s) => s.peak)).toEqual([0.3, 0.5, 0.75, 1]);
    expect(by.map((s) => s.seconds)).toEqual([6, 5, 4, 3]);
    expect(by.map((s) => s.color)).toEqual(['#941818', '#D51C1C', '#FF3030', '#FF0000']);
    expect(pulse.floor).toBeGreaterThanOrEqual(0.35);
    const css = readFileSync('src/shell.css', 'utf8');
    for (const l of LEVELS) expect(css).toContain(`--risk-${l}: ${security[l].color.toLowerCase()};`);
  });
});

describe('what scans found', () => {
  const found = (path: string, message: string, sinceMs: number, over = {}) =>
    ({ path, line: 1, column: null, severity: 'error', message, code: 'T: r', security: true, risk: 'high', sinceMs, ...over }) as const;
  const scan = (command: string, ...findings: ReturnType<typeof found>[]): Scan => ({ command, tool: 'T', atMs: 9, findings });
  it('is one incident for each finding, though two scans report it, with the earlier time', () => {
    const list = findings_of([scan('one', found('a', 'x', 5), found('a', 'x', 5)), scan('two', found('a', 'x', 3))]);
    expect(list.map((i) => i.since)).toEqual([3, 5]);
    expect(new Set(list.map((i) => i.id)).size).toBe(2);
  });
  it('keeps its name when only the line moved, and claims no containment', () => {
    const [a] = findings_of([scan('one', found('a', 'x', 5))]);
    const [b] = findings_of([scan('one', found('a', 'x', 5, { line: 80 }))]);
    expect(a.id).toBe(b.id);
    expect(a).toMatchObject({ severity: 'high', session: null, events: [], changed: ['a'] });
  });
});

describe('risks in the past', () => {
  const entry = (event: string, path: string, atMs: number): TimelineEntry =>
    ({ atMs, category: 'Security risk', event, outcome: '', severity: 'high', actor: 'You', source: 'observed', summary: 'x', path }) as TimelineEntry;
  it('are those the record opened and had not yet closed', () => {
    const list = [entry('risk-found', 'a', 1), entry('risk-found', 'b', 2), entry('risk-resolved', 'a', 3)];
    const open = (i: number) => risks_at(list, i).map((r) => r.changed![0]);
    expect([open(0), open(1), open(2)]).toEqual([['a'], ['a', 'b'], ['b']]);
    const twice = [entry('risk-found', 'a', 1), entry('risk-found', 'a', 2), entry('risk-resolved', 'a', 3)];
    expect(risks_at(twice, 2)).toHaveLength(1);
  });
});

describe('a rescan', () => {
  const again = (...paths: string[]) =>
    new SceneModel({
      repo: { root: '/demo', name: 'demo', isGit: true, worktrees: [] },
      nodes: [node('', null, 0, 'root'), ...paths.map((p) => node(p, 0, 1))],
      stats: { radius: 10, changed: 0, files: paths.length },
    } as never);
  it('has what was drawn of the same files at once, so that no mark goes out', () => {
    const drawn = Float32Array.from(model.nodes, (n) => Number(n.path === 'srcs.ts' || n.path === ''));
    const now = again('new.ts', 'srcs.ts');
    const carried = drawn_of(now, { model, drawn });
    expect([...carried!]).toEqual([1, 0, 1]);
    expect(drawn_of(now, { model, drawn })).toBe(carried); // the same answer, for every component that asks
    expect(drawn_of(model, { model, drawn })).toBe(drawn);
    expect(drawn_of(model, { model: null, drawn: null })).toBeNull();
  });
});

it('a scan in the record is no change of its files', () => {
  const e = (event: string, severity: string) =>
    ({ atMs: 1, category: 'Security risk', event, outcome: '', severity, actor: 'You', source: 'observed', summary: 'm', path: 'src/a.ts' }) as TimelineEntry;
  const past = state_at([e('risk-found', 'high'), e('risk-resolved', 'informational')], 1);
  expect(past.files).toEqual([]);
  expect(past.incidents).toHaveLength(1);
});

it('a label leads to the file it stands for, not to the first of the risk', () => {
  const held = risk('q', 'critical', 'srcs.ts', 'src/lib/b.ts');
  expect(file_at(model, held, at('src/lib/b.ts'))).toBe('src/lib/b.ts');
  expect(file_at(model, held, at('src'))).toBe('src/lib/b.ts');
  expect(file_at(model, held, at('src/a.ts'))).toBeUndefined();
});

it('the map can be narrowed to the risks of one place', () => {
  const list = [risk('a', 'high'), risk('b', 'low'), risk('c', 'high')];
  const ids = (r: readonly Incident[]) => r.map((i) => i.id).join('');
  expect(ids(filter_risks(list, null, null))).toBe('abc');
  expect(ids(filter_risks(list, 'high', { ids: ['a', 'b'], name: 'src' }))).toBe('a');
});

it('findings on screen stay while the saved ones cannot be read, except what a whole scan no longer has', () => {
  const f = (path: string) => ({ path, code: 'c', message: 'm' });
  const scan = (command: string, paths: string[], more: Partial<Scan> = {}) =>
    ({ command, tool: 'T', atMs: 1, findings: paths.map(f), ...more }) as Scan;
  const before = [scan('one', ['a', 'b']), scan('two', ['c'])];
  const paths = (now: Scan[]) => merge_scans(before, now).map((s) => `${s.command}:${s.findings.map((x) => x.path).join('')}`);
  expect(paths([])).toEqual(['one:ab', 'two:c']);
  expect(paths([scan('one', ['b'])])).toEqual(['one:b', 'two:c']);
  expect(paths([scan('one', ['b', 'd'], { incomplete: true })])).toEqual(['one:bda', 'two:c']);
});
