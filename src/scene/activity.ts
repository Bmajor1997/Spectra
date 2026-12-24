/**
 * Activity on stars, with time decay.
 *
 * Only real events feed this (agent tool calls, file-system changes,
 * diagnostics). Nothing here generates activity on its own.
 *
 *  - `touch`    an actor read or changed the file: brightens, then decays
 *               with a half-life, so recent work stands out and old work fades.
 *  - `warning`  / `error`: persist until a `resolved` event for the same star.
 *  - `resolved` briefly shows the resolution, then decays to nothing.
 */
export type ActivityKind = 'touch' | 'warning' | 'error' | 'resolved';
export type Actor = 'claude' | 'codex' | 'human' | 'system';

/** Visual state codes written to the GPU (see shaders/star.ts). */
export const STATE = { none: 0, warning: 1, error: 2, resolved: 3 } as const;

export const HALF_LIFE = { touch: 45, resolved: 8 } as const;
/** Below this, a decaying star is treated as idle again. */
const IDLE = 0.04;

interface Touch {
  at: number;
  actor: Actor;
}
interface Status {
  kind: 'warning' | 'error' | 'resolved';
  at: number;
}

const decay = (age: number, halfLife: number) => (age <= 0 ? 1 : Math.pow(0.5, age / halfLife));

/** Seconds an agent's or person's touch keeps its colour against a later watcher touch. */
const ATTRIBUTION_S = 5;

export class ActivityField {
  private touches = new Map<number, Touch>();
  private status = new Map<number, Status>();
  /** Folders with problems somewhere below them (worst severity). */
  private below = new Map<number, 'warning' | 'error'>();
  /** Bumped on every change, so callers can skip work when nothing happened. */
  version = 0;

  record(node: number, kind: ActivityKind, now: number, actor: Actor = 'system') {
    if (kind === 'touch') {
      // The watcher only sees that a file changed; it never takes the credit
      // from an agent or a person recorded for the same change moments ago.
      const prev = this.touches.get(node);
      const keep = actor === 'system' && prev && prev.actor !== 'system' && now - prev.at < ATTRIBUTION_S;
      this.touches.set(node, { at: now, actor: keep ? prev.actor : actor });
    }
    else if (kind === 'resolved') {
      // A resolution only means something where there was a problem.
      if (this.status.has(node)) this.status.set(node, { kind, at: now });
    } else this.status.set(node, { kind, at: now });
    this.version++;
  }

  clear() {
    this.touches.clear();
    this.status.clear();
    this.below.clear();
    this.version++;
  }

  /** Carry activity over to a rescanned scene; stars that no longer exist are dropped. */
  remap(to: (node: number) => number | undefined) {
    const move_entries = <T>(m: Map<number, T>) => {
      const out = new Map<number, T>();
      for (const [i, v] of m) {
        const j = to(i);
        if (j !== undefined) out.set(j, v);
      }
      return out;
    };
    this.touches = move_entries(this.touches);
    this.status = move_entries(this.status);
    this.below = move_entries(this.below);
    this.version++;
  }

  /** Stop showing a star's problem state (dismissed: not a resolution). */
  forget(node: number) {
    if (this.status.delete(node)) this.version++;
  }

  /** Mark folders that contain problems, so they can be found from above. */
  set_below(below: Map<number, 'warning' | 'error'>) {
    this.below = below;
    this.version++;
  }

  /** 0..1 illumination of one star. */
  heat(node: number, now: number): number {
    const t = this.touches.get(node);
    let h = t ? decay(now - t.at, HALF_LIFE.touch) : 0;
    const s = this.status.get(node);
    if (s?.kind === 'error') h = Math.max(h, 0.6);
    else if (s?.kind === 'warning') h = Math.max(h, 0.4);
    else if (s?.kind === 'resolved') h = Math.max(h, 0.7 * decay(now - s.at, HALF_LIFE.resolved));
    else if (!s && this.below.has(node)) h = Math.max(h, 0.3);
    return h < IDLE ? 0 : h;
  }

  state(node: number, now: number): number {
    const s = this.status.get(node);
    if (!s) return STATE[this.below.get(node) ?? 'none'];
    if (s.kind === 'resolved') return decay(now - s.at, HALF_LIFE.resolved) < IDLE ? STATE.none : STATE.resolved;
    return STATE[s.kind];
  }

  /** Who last touched the star, while its activity is still visible. */
  actor(node: number, now: number): Actor | null {
    const t = this.touches.get(node);
    return t && decay(now - t.at, HALF_LIFE.touch) >= IDLE ? t.actor : null;
  }

  /** Stars that should stay visible because of activity. Also drops expired entries. */
  active(now: number): number[] {
    const out = new Set<number>();
    for (const [i, t] of this.touches) {
      if (decay(now - t.at, HALF_LIFE.touch) >= IDLE) out.add(i);
      else this.touches.delete(i);
    }
    for (const [i] of this.status) {
      if (this.state(i, now) !== STATE.none) out.add(i);
      else this.status.delete(i);
    }
    for (const i of this.below.keys()) out.add(i);
    return [...out];
  }

  /** Problems that still need attention, for diagnostics navigation. */
  problems(): { node: number; kind: 'warning' | 'error' }[] {
    const out: { node: number; kind: 'warning' | 'error' }[] = [];
    for (const [node, s] of this.status) if (s.kind !== 'resolved') out.push({ node, kind: s.kind });
    return out.sort((a, b) => (a.kind === b.kind ? a.node - b.node : a.kind === 'error' ? -1 : 1));
  }
}
