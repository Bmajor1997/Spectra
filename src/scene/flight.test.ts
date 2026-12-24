import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Flight, MAX_AHEAD, Trail } from './flight';

const v = (x: number, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const flight = () => new Flight(v(0), v(5, -5), 10);
const fly = (f: Flight, seconds: number) => {
  let arrived = 0;
  for (let t = 0; t < seconds; t += 1 / 60) if (f.step(1 / 60)) arrived++;
  return arrived;
};

describe('an agent on its way', () => {
  it('rests until it is told where to go', () => {
    const f = flight();
    expect(fly(f, 5)).toBe(0);
    expect(f.moving).toBe(false);
    expect(f.at.length()).toBe(0);
    f.go(v(0));
    expect(fly(f, 1)).toBe(0);
  });
  it('sets off and arrives gently, on a curve, and arrives exactly', () => {
    const f = flight();
    f.go(v(10));
    const steps: number[] = [];
    let last = f.at.clone();
    let off = 0;
    while (steps.length < 400) {
      const done = f.step(1 / 60);
      steps.push(f.at.distanceTo(last));
      last = f.at.clone();
      off = Math.max(off, f.at.y);
      if (done) break;
    }
    const top = Math.max(...steps);
    expect(steps[0]).toBeLessThan(top / 20);
    expect(steps.at(-1)).toBeLessThan(top / 20);
    // Away from the centre of the map, which is below.
    expect(off).toBeGreaterThan(0.5);
    expect(f.at.toArray()).toEqual([10, 0, 0]);
    expect(f.moving).toBe(false);
  });
  it('flows through the stops in between: no halt, no sharp turn', () => {
    const f = flight();
    const stops = [v(4), v(5, 4), v(1, 6)];
    stops.forEach((s) => f.go(s));
    const path = [f.at.clone()];
    let arrived = 0;
    for (let i = 0; i < 1000 && !arrived; i++) {
      if (f.step(1 / 120)) arrived++;
      path.push(f.at.clone());
    }
    expect(arrived).toBe(1);
    for (const s of stops) expect(Math.min(...path.map((p) => p.distanceTo(s)))).toBeLessThan(0.05);
    const moves = path.slice(1).map((p, i) => p.clone().sub(path[i]));
    const top = Math.max(...moves.map((m) => m.length()));
    moves.slice(1).forEach((m, i) => {
      const slow = moves[i].length() < top * 0.05 || m.length() < top * 0.05;
      // Slow only when it sets off and settles.
      if (slow) expect(Math.min(i, moves.length - i)).toBeLessThan(moves.length * 0.12);
      else expect(m.angleTo(moves[i])).toBeLessThan(0.25);
    });
  });
  it('visits the stops in order, and leaves out the oldest when there are too many', () => {
    const f = flight();
    f.go(v(3));
    f.go(v(3, 3));
    expect(fly(f, 6)).toBe(1);
    expect(f.at.toArray()).toEqual([3, 3, 0]);
    for (let i = 0; i < 50; i++) f.go(v(i, -1));
    f.step(1 / 60);
    // The first of the last few, and not of the fifty.
    expect(f.goal.x).toBe(49);
    let least = 99;
    for (let i = 0; i < 1200; i++) {
      f.step(1 / 60);
      if (Math.abs(f.at.y + 1) < 0.01) least = Math.min(least, f.at.x);
    }
    expect(least).toBeGreaterThan(49 - MAX_AHEAD - 1);
    expect(f.at.toArray()).toEqual([49, -1, 0]);
  });
  it('is there at once when it jumps, with nothing left ahead', () => {
    const f = flight();
    f.go(v(3));
    f.step(0.1);
    f.jump(v(7));
    expect(f.moving).toBe(false);
    expect(fly(f, 1)).toBe(0);
    expect(f.at.x).toBe(7);
  });
});

describe('a trail', () => {
  it('fades by itself and is gone after its time', () => {
    const t = new Trail(20, 1);
    for (let i = 0; i < 5; i++) t.add(v(i), i * 0.1);
    const now = t.read(0.4);
    expect(now).toHaveLength(5);
    expect(now[0].strength).toBeLessThan(now[4].strength);
    expect(now[4].strength).toBe(1);
    expect(t.read(1.35)).toEqual([]);
    expect(t.read(9)).toEqual([]);
  });
  it('is bounded, however fast its agent moves', () => {
    const t = new Trail(10, 1);
    for (let i = 0; i < 1000; i++) t.add(v(i), i * 1e-4);
    expect(t.read(0.1).length).toBeLessThanOrEqual(10);
    expect(t.read(0.1).at(-1)!.x).toBe(999);
  });
  it('fades to nothing at any frame rate, and is never cut off', () => {
    for (const fps of [30, 60, 144, 240]) {
      const t = new Trail(96, 1.9);
      for (let i = 0; i <= 4 * fps; i++) t.add(v(i / fps), i / fps);
      const [far] = t.read(4);
      expect(far.strength).toBeLessThan(0.05);
    }
  });
});
