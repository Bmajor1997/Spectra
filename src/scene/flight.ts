import * as THREE from 'three';

/**
 * One agent's way across the map. It only goes where it is told: to the files its session reported, in that
 * order, and to a meeting and back. It sets off gently on a sweeping curve, passes through the stops in between
 * without halting or turning sharply, and settles at the last.
 */
const MIN_S = 0.9;
const MAX_S = 2.2;
/** Stops still ahead: past this the older ones are left out, so that the core keeps up with its agent. */
export const MAX_AHEAD = 4;
/** How far a curve swings out as it leaves, and back as it arrives. */
const SWING = 0.95;
const SETTLE = 0.4;
/** Closer than this is the same place. */
const SAME = 1e-4;

export class Flight {
  readonly at = new THREE.Vector3();
  private ahead: THREE.Vector3[] = [];
  /** The leg being flown: a cubic curve. */
  private p0 = new THREE.Vector3();
  private p1 = new THREE.Vector3();
  private p2 = new THREE.Vector3();
  private to: THREE.Vector3 | null = null;
  private t = 0;
  private seconds = 1;
  /** Speed along the curve at its start and end, as a share of an even pace. */
  private in = 0;
  private out = 0;
  /** World units in a second, and which way, at the end of the last leg; 0 at rest. */
  private speed = 0;
  private heading = new THREE.Vector3();

  /** `centre`: curves swing away from the middle of the map, as its threads do. `reach`: a long way on it. */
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
    this.speed = 0;
  }

  private leave(to: THREE.Vector3, view: THREE.Vector3) {
    const far = this.at.distanceTo(to);
    const straight = to.clone().sub(this.at).normalize();
    // Sideways as the viewer sees it, so that the curve is seen as one; outwards from the middle of the map.
    const side = new THREE.Vector3().crossVectors(straight, view);
    if (side.lengthSq() < SAME) side.set(-straight.y, straight.x, 0);
    if (side.lengthSq() < SAME) side.set(1, 0, 0);
    side.normalize();
    const middle = this.at.clone().lerp(to, 0.5).sub(this.centre);
    if (middle.dot(side) < 0) side.negate();
    const next = this.ahead[0];
    const start = this.speed > 0 ? this.heading.clone() : straight.clone().addScaledVector(side, SWING).normalize();
    // Towards the stop after this one, if there is one; else it swings back a little before it settles.
    const end = next
      ? next.clone().sub(this.at).normalize()
      : straight
          .clone()
          .addScaledVector(side, this.speed > 0 ? 0 : SETTLE)
          .normalize();
    this.p0.copy(this.at);
    this.p1.copy(this.at).addScaledVector(start, far * 0.4);
    this.p2.copy(to).addScaledVector(end, -far * 0.4);
    this.to = to;
    this.t = 0;
    // With more stops ahead it hurries, and still visits each.
    this.seconds = Math.min(MAX_S, MIN_S + (MAX_S - MIN_S) * (far / this.reach)) / (1 + 0.4 * this.ahead.length);
    // It keeps the speed it came with. An even pace covers 1.2 of `far` at either end of the curve.
    this.in = Math.min(2, (this.speed * this.seconds) / Math.max(1e-6, far * 1.2));
    this.out = next ? 0.8 : 0;
  }

  /** Move for `dt` seconds; `view`: which way the viewer looks. True when it came to rest during this step. */
  step(dt: number, view: THREE.Vector3 = FORWARD): boolean {
    if (!this.to) {
      const next = this.ahead.shift();
      if (!next) return false;
      this.leave(next, view);
    }
    const to = this.to!;
    const all = this.t + dt / this.seconds;
    const t = (this.t = Math.min(1, all));
    const e = this.in * (t * t * t - 2 * t * t + t) + t * t * (3 - 2 * t) + this.out * (t * t * t - t * t);
    const u = 1 - e;
    this.at
      .set(0, 0, 0)
      .addScaledVector(this.p0, u * u * u)
      .addScaledVector(this.p1, 3 * u * u * e)
      .addScaledVector(this.p2, 3 * u * e * e)
      .addScaledVector(to, e * e * e);
    if (t < 1) return false;
    this.at.copy(to);
    this.to = null;
    this.heading.copy(to).sub(this.p2);
    this.speed = (3 * this.heading.length() * this.out) / this.seconds;
    this.heading.normalize();
    if (!this.ahead.length) return true;
    // What is left of the time belongs to the next leg: no hitch at a stop.
    return this.step((all - 1) * this.seconds, view);
  }
}
const FORWARD = new THREE.Vector3(0, 0, -1);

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
    // No denser than it has room for, so that it fades out and is never cut off: the newest point goes along until
    // the next one is due.
    const before = this.points.at(-2);
    if (last && before && last.at - before.at < this.seconds / (this.size - 2)) {
      Object.assign(last, { x: p.x, y: p.y, z: p.z, at: now, along });
      return;
    }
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
