import { describe, expect, it } from 'vitest';
import type { Scene, SceneNode } from '../bridge/types';
import { ActivityField, HALF_LIFE, STATE } from './activity';
import { DENSITY_BUDGET, ZOOM, emphasis, visibleSet, zoomExpansion } from './detail';
import { labelPriority } from './labels';
import { SceneModel } from './model';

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
    const r = m.localRadiusCached(sub);
    const shown = visibleSet(m, { focus: 0, mode: 'focus', density: 'sparse', budget: 20 });
    expect(shown[sub]).toBe(1);
    const [x, y, z] = m.nodes[sub].pos;
    const cam = (k: number) => [x, y, z + k * r] as const;
    const far = zoomExpansion(m, cam(ZOOM.exit + 1), new Set(), shown);
    expect(far.has(sub)).toBe(false);
    const near = zoomExpansion(m, cam(ZOOM.enter - 0.2), new Set(), shown);
    expect(near.has(sub)).toBe(true);
    // Between enter and exit: stays open if open, stays closed if closed.
    const mid = (ZOOM.enter + ZOOM.exit) / 2;
    expect(zoomExpansion(m, cam(mid), near, shown).has(sub)).toBe(true);
    expect(zoomExpansion(m, cam(mid), new Set(), shown).has(sub)).toBe(false);
    // Past exit it closes.
    expect(zoomExpansion(m, cam(ZOOM.exit + 0.2), near, shown).has(sub)).toBe(false);
  });

  it('reveals the children of camera-opened folders, but not in Universe mode', () => {
    const m = tree();
    const sub = at(m, 'd1/s2');
    const file = at(m, 'd1/s2/f3.ts');
    const zoomOpen = new Set([sub]);
    expect(visibleSet(m, { focus: 0, mode: 'focus', density: 'sparse', budget: 20 })[file]).toBe(0);
    expect(visibleSet(m, { focus: 0, mode: 'focus', density: 'sparse', budget: 20, zoomOpen })[file]).toBe(1);
    expect(visibleSet(m, { focus: 0, mode: 'universe', density: 'sparse', budget: 20, zoomOpen })[file]).toBe(0);
  });
});

describe('visualization modes and density', () => {
  it('Full Detail shows every star', () => {
    const m = tree();
    expect(visibleSet(m, { focus: 0, mode: 'detail', density: 'sparse', budget: 20 }).every((v) => v === 1)).toBe(true);
  });

  it('density raises the overview budget', () => {
    expect(DENSITY_BUDGET.sparse).toBeLessThan(DENSITY_BUDGET.balanced);
    expect(DENSITY_BUDGET.balanced).toBeLessThan(DENSITY_BUDGET.dense);
  });

  it('keeps the overview bounded in a large repository and reveals the active file trail', () => {
    const m = tree(1000);
    const active = at(m, 'd2/s3/f999.ts');
    const mask = visibleSet(m, { focus: 0, mode: 'focus', density: 'sparse', active: [active] });
    expect(m.size).toBeGreaterThan(12000);
    expect(mask.reduce((count, visible) => count + visible, 0)).toBeLessThanOrEqual(
      DENSITY_BUDGET.sparse + m.trail(active).length,
    );
    for (const i of m.trail(active)) expect(mask[i]).toBe(1);
  });

  it('user-expanded folders and active stars are shown with their trail', () => {
    const m = tree();
    const file = at(m, 'd2/s3/f4.ts');
    const v = visibleSet(m, { focus: 0, mode: 'universe', density: 'sparse', budget: 20, expanded: new Set([at(m, 'd2/s3')]) });
    expect(v[file]).toBe(1);
    const w = visibleSet(m, { focus: 0, mode: 'universe', density: 'sparse', budget: 20, active: [at(m, 'd0/s1/f0.ts')] });
    for (const i of m.trail(at(m, 'd0/s1/f0.ts'))) expect(w[i]).toBe(1);
  });

  it('Focus mode makes everything outside the focused subtree recede', () => {
    const m = tree();
    const focus = at(m, 'd1');
    const e = emphasis(m, { focus, selected: null, mode: 'focus' });
    expect(e[focus]).toBe(1);
    expect(e[0]).toBe(1); // on the trail
    expect(e[at(m, 'd1/s0/f0.ts')]).toBeGreaterThan(0.7);
    expect(e[at(m, 'd0/s0/f0.ts')]).toBeLessThan(0.3);
    const calm = emphasis(m, { focus, selected: null, mode: 'detail' });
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
    const out = labelPriority(m, {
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
    const out = labelPriority(m, { focus: 0, selected: 5, hovered: null, showLabels: false, problems: [9] });
    expect(out).toEqual([5, 9]);
  });

  it('labels only folders at the overview', () => {
    const m = tree();
    const out = labelPriority(m, { focus: 0, selected: null, hovered: null, showLabels: true });
    expect(out.every((i) => m.nodes[i].kind !== 'file')).toBe(true);
  });
});
