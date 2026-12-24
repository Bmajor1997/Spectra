import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Trail } from '../../scene/flight';
import { core, identity } from '../../theme';
import { clear } from './clear';
import { CoreField, TrailField, type CoreSpec } from './field';
import { AGENT_LOOK, BADGE, GUARDIAN_LOOK, RING, detail, type Look } from './look';

/** What is left of a look in a still picture without colour. */
const shape = (l: Look) => [l.badge, l.ring, l.energy].join();
const spec = (over: Partial<CoreSpec> = {}): CoreSpec => ({
  at: new THREE.Vector3(1, 2, 3),
  r: 0.5,
  who: identity.codex,
  look: AGENT_LOOK.working,
  energy: 1,
  turn: 0,
  detail: 1,
  ripple: 0,
  pulse: 0,
  seed: 0,
  focus: false,
  wind: { x: 0, y: 1 },
  ...over,
});
const facing = new THREE.Quaternion();
const value = (f: CoreField, name: string, i: number) => {
  const a = f.mesh.geometry.getAttribute(name);
  return Array.from({ length: a.itemSize }, (_, k) => a.array[i * a.itemSize + k]);
};

describe('how states look', () => {
  it('each differs from every other without colour and without motion', () => {
    for (const looks of [AGENT_LOOK, GUARDIAN_LOOK]) {
      const shapes = Object.values(looks).map(shape);
      expect(new Set(shapes).size).toBe(shapes.length);
    }
  });
  it('only what works or talks burns brightly, and nothing held or stopped travels', () => {
    for (const s of ['blocked', 'paused', 'stopped', 'quarantined', 'unknown'] as const) {
      expect(AGENT_LOOK[s].moves).toBe(false);
      expect(AGENT_LOOK[s].turns).toBe(0);
      expect(AGENT_LOOK[s].energy).toBeLessThan(AGENT_LOOK.idle.energy);
    }
  });
  it('only a quarantine has Guardian’s containment', () => {
    expect(
      Object.entries(AGENT_LOOK)
        .filter(([, l]) => l.ring === RING.containment)
        .map(([s]) => s),
    ).toEqual(['quarantined']);
  });
  it('Guardian is whole and unmarked only when it is calm', () => {
    const calm = Object.entries(GUARDIAN_LOOK).filter(([, l]) => l.ring === RING.guard && l.badge === BADGE.none);
    expect(calm.map(([s]) => s)).toEqual(['ready', 'monitoring']);
    expect(GUARDIAN_LOOK.unavailable).toMatchObject({ ring: RING.broken, energy: 0, pulses: 'no' });
    expect(GUARDIAN_LOOK.failure.ring).toBe(RING.broken);
  });
  it('has fine structure only where there is room for it', () => {
    expect(detail(core.farPx, core.detailPx)).toBe(0);
    expect(detail(core.maxPx, core.detailPx)).toBe(1);
  });
});

describe('cores drawn together', () => {
  it('carry each identity’s own colours', () => {
    const f = new CoreField(4);
    f.put(0, spec(), facing);
    f.put(1, spec({ who: identity['claude-code'] }), facing);
    f.put(2, spec({ who: identity.guardian, look: GUARDIAN_LOOK.ready }), facing);
    f.commit(3);
    expect(f.mesh.count).toBe(3);
    const bodies = [0, 1, 2].map((i) => value(f, 'aBody', i).join());
    expect(new Set(bodies).size).toBe(3);
    // Only Guardian is glass.
    expect([0, 1, 2].map((i) => value(f, 'aMark', i)[0])).toEqual([0, 0, 1]);
  });
  it('free what they hold on the graphics card', () => {
    const f = new CoreField(2);
    const trails = new TrailField(8);
    const freed = vi.fn();
    f.mesh.geometry.addEventListener('dispose', freed);
    (f.mesh.material as THREE.Material).addEventListener('dispose', freed);
    f.mesh.addEventListener('dispose', freed);
    trails.mesh.geometry.addEventListener('dispose', freed);
    trails.mesh.material.addEventListener('dispose', freed);
    f.dispose();
    trails.dispose();
    expect(freed).toHaveBeenCalledTimes(5);
  });
});

describe('the ribbons of trails', () => {
  const eye = new THREE.Vector3(0, 0, 9);
  const trail = (n: number) => {
    const t = new Trail(99, 1);
    for (let i = 0; i < n; i++) t.add(new THREE.Vector3(i, 0, 0), i * 1e-3);
    return t.read(0.1);
  };
  it('are drawn while there is a trail and never beyond their room', () => {
    const f = new TrailField(10);
    f.begin();
    f.put(trail(6), identity.codex.body, 1, eye);
    f.put(trail(6), identity.codex.body, 1, eye);
    f.commit();
    expect(f.mesh.visible).toBe(true);
    expect(f.mesh.geometry.drawRange.count).toBe(5 * 6);
    f.begin();
    f.commit();
    expect(f.mesh.visible).toBe(false);
  });
});

describe('cores near one another', () => {
  it('make room, and stay where they are when there is room', () => {
    const first = { x: 0, y: 0, r: 14 };
    expect(clear(100, 0, 14, [first])).toEqual({ x: 100, y: 0 });
    const at = clear(3, 0, 14, [first]);
    expect(at.y).toBe(0);
    expect(at.x).toBeGreaterThan(28);
  });
  it('are all seen when several rest at one star', () => {
    const placed: { x: number; y: number; r: number }[] = [];
    for (let i = 0; i < 4; i++) placed.push({ ...clear(0, 0, 14, placed), r: 14 });
    placed.forEach((a, i) =>
      placed.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(28)),
    );
  });
});
