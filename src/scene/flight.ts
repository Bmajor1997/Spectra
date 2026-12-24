import * as THREE from 'three';

/**
 * One agent's way across the map. It only goes where it is told: to the files its session reported, in that
 * order, and to a meeting and back. It sets off and arrives gently, along a curve, and rests in between.
 */
const MIN_S = 0.7;
const MAX_S = 1.7;
/** Stops still ahead: past this the older ones are left out, so that the sphere keeps up with its agent. */
export const MAX_AHEAD = 4;
/** How far a curve leaves the straight line, as a share of its length. */
const BOW = 0.2;
/** Closer than this is the same place. */
const SAME = 1e-4;

const smooth = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

export class Flight {
  readonly at = new THREE.Vector3();
  private ahead: THREE.Vector3[] = [];
  private from = new THREE.Vector3();
  private bend = new THREE.Vector3();
  private to: THREE.Vector3 | null = null;
  private t = 0;
  private seconds = 1;

  /** `centre`: curves bend away from the middle of the map, as its threads do. `reach`: a long way on it. */
  constructor(
    start: THREE.Vector3,
    private centre: THREE.Vector3,
    private reach: number,
  ) {
    this.at.copy(start);
  }

  get moving() {
    return this.to !== null;
  }

  /** Where it will come to rest. */
  get goal(): THREE.Vector3 {
    return this.ahead.at(-1) ?? this.to ?? this.at;
  }

  /** Go there after what is already ahead. */
  go(place: THREE.Vector3) {
    if (this.goal.distanceToSquared(place) < SAME) return;
    this.ahead.push(place.clone());
    if (this.ahead.length > MAX_AHEAD) this.ahead.splice(0, this.ahead.length - MAX_AHEAD);
  }

  /** Be there at once: with reduced motion, or when the map itself changed. */
  jump(place: THREE.Vector3) {
    this.at.copy(place);
    this.ahead = [];
    this.to = null;
  }

  /** Move for `dt` seconds. True when it arrived at a stop during this step. */
  step(dt: number): boolean {
    if (!this.to) {
      const next = this.ahead.shift();
      if (!next) return false;
      const far = this.at.distanceTo(next);
      this.from.copy(this.at);
      this.bend.copy(this.at).lerp(next, 0.5);
      const out = this.bend.clone().sub(this.centre);
      // Through the very middle there is no outward: up is as good.
      if (out.lengthSq() < SAME) out.set(0, 1, 0);
      this.bend.addScaledVector(out.normalize(), far * BOW);
      this.to = next;
      this.t = 0;
      this.seconds = Math.min(MAX_S, MIN_S + (MAX_S - MIN_S) * (far / this.reach));
    }
    // With more stops ahead it hurries, and still visits each.
    this.t = Math.min(1, this.t + (dt / this.seconds) * (1 + 0.5 * this.ahead.length));
    const e = smooth(this.t);
    const u = 1 - e;
    this.at
      .set(0, 0, 0)
      .addScaledVector(this.from, u * u)
      .addScaledVector(this.bend, 2 * u * e)
      .addScaledVector(this.to, e * e);
    if (this.t < 1) return false;
    this.at.copy(this.to);
    this.to = null;
    return true;
  }
}

/** The way an agent just came, newest last. Bounded, and it fades by itself: what rests has no trail. */
export class Trail {
  private points: { x: number; y: number; z: number; at: number; along: number; strength: number }[] = [];
  constructor(
    readonly size: number,
    readonly seconds: number,
  ) {}

  add(p: THREE.Vector3, now: number) {
    const last = this.points.at(-1);
    // How far it has come, so that what it shed stays where it was.
    const along = last ? last.along + Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z) : 0;
    this.points.push({ x: p.x, y: p.y, z: p.z, at: now, along, strength: 1 });
    if (this.points.length > this.size) this.points.shift();
  }

  clear() {
    this.points = [];
  }

  /** What is left of it now, each point with its strength from 0 to 1. Good until the next call: nothing is copied. */
  read(now: number): readonly { x: number; y: number; z: number; along: number; strength: number }[] {
    while (this.points.length && now - this.points[0].at >= this.seconds) this.points.shift();
    // One point is no trail.
    if (this.points.length < 2) return [];
    for (const p of this.points) p.strength = 1 - (now - p.at) / this.seconds;
    return this.points;
  }
}
