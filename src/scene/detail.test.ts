import { describe, expect, it } from 'vitest';
import type { Scene, SceneNode } from '../bridge/types';
import { ActivityField, HALF_LIFE, STATE } from './activity';
import { DENSITY_BUDGET, ZOOM, node_emphasis, visible_set, zoom_expansion } from './detail';
import { label_priority } from './labels';
import { JOIN_PX, changed_files, drawn_at, joined_folders, outermost, with_folders } from './lens';
import { SceneModel, list_rows } from './model';

/**
 * Synthetic unit-test tree (not a real repository): root → 3 folders, each
 * with 4 subfolders of 5 files, laid out on a line so distances are exact.
 */
function tree(filesPerFolder = 5): SceneModel {
  const nodes: SceneNode[] = [];
  const add = (parent: number | null, name: string, kind: SceneNode['kind'], pos: [number, number, number]) => {
    const path = parent === null ? '' : [nodes[parent].path, name].filter(Boolean).join('/');
    const depth = parent === null ? 0 : nodes[parent].depth + 1;
    nodes.push({
      id: nodes.length.toString(16).padStart(16, '0'),
      parent,
      name,
      path,
      kind,
      depth,
      size: 1,
      files: 0,
      descendants: 0,
      children: [],
      pos,
      changedBelow: 0,
      isSymlink: false,
    });
    if (parent !== null) nodes[parent].children.push(nodes.length - 1);
    return nodes.length - 1;
  };
  const root = add(null, 'repo', 'root', [0, 0, 0]);
  for (let a = 0; a < 3; a++) {
    const dir = add(root, `d${a}`, 'dir', [100 * (a + 1), 0, 0]);
    for (let b = 0; b < 4; b++) {
      const sub = add(dir, `s${b}`, 'dir', [100 * (a + 1) + 10 * (b + 1), 0, 0]);
      for (let c = 0; c < filesPerFolder; c++) add(sub, `f${c}.ts`, 'file', [100 * (a + 1) + 10 * (b + 1), c + 1, 0]);
    }
  }
  const scene = {
    schema: 1,
    repo: { name: 'repo', root: '/repo', isGit: false, branch: null, head: null, worktrees: [] },
    nodes,
    unindexedChanges: [],
    stats: { dirs: 15, files: 12 * filesPerFolder, maxDepth: 3, changed: 0, truncated: false, radius: 300, indexMs: 0, layoutMs: 0 },
  } as Scene;
  return new SceneModel(scene);
}

const at = (m: SceneModel, p: string) => m.byPath.get(p)!;

describe('semantic zoom with hysteresis', () => {
  it('opens a folder as the camera approaches and keeps it open inside the hysteresis band', () => {
    const m = tree();
    const sub = at(m, 'd0/s0');
    const r = m.local_radius_cached(sub);
    const shown = visible_set(m, { focus: 0, mode: 'focus', density: 'sparse', budget: 20 });
    expect(shown[sub]).toBe(1);
    const [x, y, z] = m.nodes[sub].pos;
    const cam = (k: number) => [x, y, z + k * r] as const;
    const far = zoom_expansion(m, cam(ZOOM.exit + 1), new Set(), shown);
    expect(far.has(sub)).toBe(false);
    const near = zoom_expansion(m, cam(ZOOM.enter - 0.2), new Set(), shown);
    expect(near.has(sub)).toBe(true);
    // Between enter and exit: stays open if open, stays closed if closed.
    const mid = (ZOOM.enter + ZOOM.exit) / 2;
    expect(zoom_expansion(m, cam(mid), near, shown).has(sub)).toBe(true);
    expect(zoom_expansion(m, cam(mid), new Set(), shown).has(sub)).toBe(false);
    // Past exit it closes.
    expect(zoom_expansion(m, cam(ZOOM.exit + 0.2), near, shown).has(sub)).toBe(false);
  });

  it('reveals the children of camera-opened folders, but not in Universe mode', () => {
    const m = tree();
    const sub = at(m, 'd1/s2');
    const file = at(m, 'd1/s2/f3.ts');
    const zoomOpen = new Set([sub]);
    expect(visible_set(m, { focus: 0, mode: 'focus', density: 'sparse', budget: 20 })[file]).toBe(0);
    expect(visible_set(m, { focus: 0, mode: 'focus', density: 'sparse', budget: 20, zoomOpen })[file]).toBe(1);
    expect(visible_set(m, { focus: 0, mode: 'universe', density: 'sparse', budget: 20, zoomOpen })[file]).toBe(0);
  });
});

describe('visualization modes and density', () => {
  it('Full Detail shows every star', () => {
    const m = tree();
    expect(visible_set(m, { focus: 0, mode: 'detail', density: 'sparse', budget: 20 }).every((v) => v === 1)).toBe(true);
  });

  it('density raises the overview budget', () => {
    expect(DENSITY_BUDGET.sparse).toBeLessThan(DENSITY_BUDGET.balanced);
    expect(DENSITY_BUDGET.balanced).toBeLessThan(DENSITY_BUDGET.dense);
  });

  it('keeps the overview bounded in a large repository and reveals the active file trail', () => {
    const m = tree(1000);
    const active = at(m, 'd2/s3/f999.ts');
    const mask = visible_set(m, { focus: 0, mode: 'focus', density: 'sparse', active: [active] });
    expect(m.size).toBeGreaterThan(12000);
    expect(mask.reduce((count, visible) => count + visible, 0)).toBeLessThanOrEqual(
      DENSITY_BUDGET.sparse + m.trail(active).length,
    );
    for (const i of m.trail(active)) expect(mask[i]).toBe(1);
  });

  it('user-expanded folders and active stars are shown with their trail', () => {
    const m = tree();
    const file = at(m, 'd2/s3/f4.ts');
    const v = visible_set(m, { focus: 0, mode: 'universe', density: 'sparse', budget: 20, expanded: new Set([at(m, 'd2/s3')]) });
    expect(v[file]).toBe(1);
    const w = visible_set(m, { focus: 0, mode: 'universe', density: 'sparse', budget: 20, active: [at(m, 'd0/s1/f0.ts')] });
    for (const i of m.trail(at(m, 'd0/s1/f0.ts'))) expect(w[i]).toBe(1);
  });

  it('a filtered map still shows the file the user went to', () => {
    const m = tree();
    const file = at(m, 'd2/s3/f4.ts');
    const v = visible_set(m, { focus: 0, mode: 'focus', density: 'sparse', only: new Set([0]), selected: file });
    for (const i of m.trail(file)) expect(v[i]).toBe(1);
  });

  it('Focus mode makes everything outside the focused subtree recede', () => {
    const m = tree();
    const focus = at(m, 'd1');
    const e = node_emphasis(m, { focus, selected: null, mode: 'focus' });
    expect(e[focus]).toBe(1);
    expect(e[0]).toBe(1); // on the trail
    expect(e[at(m, 'd1/s0/f0.ts')]).toBeGreaterThan(0.7);
    expect(e[at(m, 'd0/s0/f0.ts')]).toBeLessThan(0.3);
    const calm = node_emphasis(m, { focus, selected: null, mode: 'detail' });
    expect(calm[at(m, 'd0/s0/f0.ts')]).toBeGreaterThan(e[at(m, 'd0/s0/f0.ts')]);
  });
});

describe('activity decay and states', () => {
  it('a touch decays by half each half-life and then goes idle', () => {
    const f = new ActivityField();
    f.record(7, 'touch', 100, 'claude');
    expect(f.heat(7, 100)).toBe(1);
    expect(f.heat(7, 100 + HALF_LIFE.touch)).toBeCloseTo(0.5);
    expect(f.actor(7, 101)).toBe('claude');
    expect(f.active(110)).toEqual([7]);
    expect(f.heat(7, 100 + HALF_LIFE.touch * 6)).toBe(0);
    expect(f.active(100 + HALF_LIFE.touch * 6)).toEqual([]);
  });

  it('errors persist until resolved; the resolution fades', () => {
    const f = new ActivityField();
    f.record(3, 'error', 0);
    f.record(4, 'warning', 0);
    expect(f.state(3, 10_000)).toBe(STATE.error);
    expect(f.problems()).toEqual([
      { node: 3, kind: 'error' },
      { node: 4, kind: 'warning' },
    ]);
    f.record(3, 'resolved', 50);
    expect(f.state(3, 51)).toBe(STATE.resolved);
    expect(f.state(3, 50 + HALF_LIFE.resolved * 8)).toBe(STATE.none);
    expect(f.problems()).toEqual([{ node: 4, kind: 'warning' }]);
  });

  it('a resolution without a prior problem is ignored', () => {
    const f = new ActivityField();
    f.record(9, 'resolved', 0);
    expect(f.state(9, 0)).toBe(STATE.none);
    expect(f.active(0)).toEqual([]);
  });
});

describe('label priority', () => {
  it('orders interaction, problems, activity, trail, then children by size, within a cap', () => {
    const m = tree();
    const d1 = at(m, 'd1');
    const out = label_priority(m, {
      focus: d1,
      selected: at(m, 'd1/s0/f1.ts'),
      hovered: at(m, 'd2'),
      showLabels: true,
      problems: [at(m, 'd0/s0/f0.ts')],
      active: [at(m, 'd0/s1/f2.ts')],
      cap: 4,
    });
    expect(out.map((i) => m.nodes[i].path)).toEqual(['d2', 'd1/s0/f1.ts', 'd0/s0/f0.ts', 'd0/s1/f2.ts', '', 'd1', 'd1/s0']);
  });

  it('keeps interaction and problem labels when labels are turned off', () => {
    const m = tree();
    const out = label_priority(m, { focus: 0, selected: 5, hovered: null, showLabels: false, problems: [9] });
    expect(out).toEqual([5, 9]);
  });

  it('labels only folders at the overview', () => {
    const m = tree();
    const out = label_priority(m, { focus: 0, selected: null, hovered: null, showLabels: true });
    expect(out.every((i) => m.nodes[i].kind !== 'file')).toBe(true);
  });
});

describe('what a view brings out on the map', () => {
  const m = tree();
  const file = m.nodes.findIndex((n) => n.kind === 'file');
  const folder = m.nodes[file].parent!;
  const other = m.nodes.findIndex((n) => n.kind === 'file' && n.parent !== folder);

  it('a filter shows its files, their folders, and where the user is, in every mode', () => {
    const only = with_folders(m, [file]);
    for (const mode of ['universe', 'focus', 'detail'] as const) {
      const vis = visible_set(m, { focus: 0, mode, density: 'dense', only });
      expect([...vis.keys()].filter((i) => vis[i])).toEqual([...only].sort((a, b) => a - b));
    }
    expect(visible_set(m, { focus: m.nodes[other].parent!, mode: 'detail', density: 'dense', only })[m.nodes[other].parent!]).toBe(1);
  });
  it('a filtered map names only what it draws, and its list has the same lines', () => {
    const only = with_folders(m, [file]);
    const named = label_priority(m, { focus: 0, selected: null, hovered: null, showLabels: true, only });
    expect(named).toContain(file);
    expect(named.every((i) => only.has(i))).toBe(true);
    const rows = list_rows(m.nodes, new Set(m.nodes.map((n) => n.path)), only);
    expect(new Set(rows.map((r) => r.node))).toEqual(only);
    expect(rows.every((r) => r.of === 1)).toBe(true);
  });
  it('lit files stand out from the rest, and the selection still shows', () => {
    const e = node_emphasis(m, { focus: 0, selected: other, mode: 'focus', lit: with_folders(m, [file]) });
    expect(e[file]).toBe(1);
    expect(e[other]).toBe(1);
    expect(Math.min(...e)).toBeLessThan(0.3);
  });
  it('a protected folder stands for its contents', () => {
    expect(outermost(m, [file, folder, other])).toEqual([folder, other]);
  });
  it('only files with a change count as changed', () => {
    expect(changed_files(m)).toEqual([]);
    const t = tree();
    t.nodes[file].change = 'modified';
    expect(changed_files(t)).toEqual([file]);
  });
});

describe('agents that are close together on screen', () => {
  const m = tree();
  const files = m.nodes.flatMap((n, i) => (n.kind === 'file' ? [i] : []));
  const folder = m.nodes[files[0]].parent!;
  const pair = files.filter((i) => m.nodes[i].parent === folder).slice(0, 2);
  const [f, ...ps] = [folder, ...pair].map((i) => m.nodes[i].pos);
  const spread = Math.max(...ps.map((p) => Math.hypot(p[0] - f[0], p[1] - f[1], p[2] - f[2])));
  const at = (px: number) => () => spread / px;

  it('share their folder, and part only when clearly apart', () => {
    expect(joined_folders(m, pair, at(JOIN_PX.near - 1), new Set()).has(folder)).toBe(true);
    expect(joined_folders(m, pair, at(JOIN_PX.near + 1), new Set()).has(folder)).toBe(false);
    expect(joined_folders(m, pair, at(JOIN_PX.near + 1), new Set([folder])).has(folder)).toBe(true);
    expect(joined_folders(m, pair, at(JOIN_PX.far + 1), new Set([folder])).has(folder)).toBe(false);
  });
  it('are drawn at the outermost joined folder; one alone keeps its file, and none is drawn at the root', () => {
    const joined = joined_folders(m, pair, () => 1e9, new Set());
    expect(joined.has(0)).toBe(false);
    expect(drawn_at(m, joined, pair[0])).toBe(m.trail(pair[0])[1]);
    expect(joined_folders(m, [pair[0]], () => 1e9, new Set()).size).toBe(0);
    expect(drawn_at(m, new Set(), pair[0])).toBe(pair[0]);
  });
});
