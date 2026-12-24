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
  it('visits every stop in order, and leaves out the oldest when there are too many', () => {
    const f = flight();
    f.go(v(3));
    f.go(v(3, 3));
    expect(fly(f, 6)).toBe(2);
    expect(f.at.toArray()).toEqual([3, 3, 0]);
    for (let i = 0; i < 50; i++) f.go(v(i, -1));
    expect(fly(f, 20)).toBe(MAX_AHEAD);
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
    const t = new Trail(10, 1);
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
    expect(t.read(0.1)).toHaveLength(10);
  });
});
