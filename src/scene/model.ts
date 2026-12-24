import type { Scene, SceneNode } from '../bridge/types';

/** Hash a 16-hex-char id into a stable unit float (per salt). */
export function stable_number(id: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** Visual radius of a star (world units). Fixed: pulsation never changes it. */
export function node_radius(n: SceneNode): number {
  if (n.kind === 'root') return 0.3;
  if (n.kind === 'dir') return 0.12 + 0.022 * Math.min(6, Math.log2(1 + n.files));
  return 0.065;
}

/** Radius of a star's invisible click target (world units). */
export const pick_radius = (star: number) => Math.max(star * 5, 0.45);

/** A folder's contents in reading order: folders first, then by name. */
export function folder_contents(nodes: readonly SceneNode[], i: number): number[] {
  return [...nodes[i].children].sort((a, b) => {
    const A = nodes[a];
    const B = nodes[b];
    return +(B.kind === 'dir') - +(A.kind === 'dir') || A.name.localeCompare(B.name);
  });
}

/** One line of the map's list. */
export interface ListRow {
  node: number;
  level: number;
  /** Its place among its folder's contents, from 1, and how many there are. */
  at: number;
  of: number;
  open: boolean | null;
}

/** The lines of the map's list: the repository, and what is in each open folder (by path). `only`: the map's filter. */
export function list_rows(
  nodes: readonly SceneNode[],
  open: ReadonlySet<string>,
  only: ReadonlySet<number> | null = null,
): ListRow[] {
  const out: ListRow[] = [];
  const add = (node: number, level: number, at: number, of: number) => {
    const n = nodes[node];
    const isOpen = n.kind === 'file' ? null : open.has(n.path);
    out.push({ node, level, at, of, open: isOpen });
    if (!isOpen) return;
    const inside = folder_contents(nodes, node).filter((c) => !only || only.has(c));
    inside.forEach((c, i, all) => add(c, level + 1, i + 1, all.length));
  };
  if (nodes.length) add(0, 1, 1, 1);
  return out;
}

/** The listed line that stands for a file or folder: its own, or the closed folder it is in. */
export function line_for(nodes: readonly SceneNode[], listed: ReadonlySet<number>, node: number): number {
  let at = node;
  while (!listed.has(at) && nodes[at].parent !== null) at = nodes[at].parent!;
  return at;
}

export class SceneModel {
  readonly scene: Scene;
  readonly nodes: SceneNode[];
  readonly positions: Float32Array;
  readonly byPath = new Map<string, number>();
  readonly byId = new Map<string, number>();
  /** Count of nodes at each depth. */
  readonly depthCounts: number[];

  constructor(scene: Scene) {
    this.scene = scene;
    this.nodes = scene.nodes;
    this.positions = new Float32Array(this.nodes.length * 3);
    const depthCounts: number[] = [];
    this.nodes.forEach((n, i) => {
      this.positions.set(n.pos, i * 3);
      this.byPath.set(n.path, i);
      this.byId.set(n.id, i);
      depthCounts[n.depth] = (depthCounts[n.depth] ?? 0) + 1;
    });
    this.depthCounts = Array.from(depthCounts, (c) => c ?? 0);
  }

  /**
   * Framing radius for the overview: a high percentile of node distances so
   * that a few far-flung stars do not shrink the whole environment.
   */
  private _frame: { center: [number, number, number]; radius: number } | null = null;
  /**
   * Overview framing: centre on the centroid of what the overview shows and
   * use a high percentile of distances from it, so lopsided trees are not
   * foreshortened and a few far-flung stars do not shrink the scene.
   */
  get frame(): { center: [number, number, number]; radius: number } {
    if (this._frame) return this._frame;
    const vis = this.visibility(0);
    const pts = this.nodes.filter((_, i) => vis[i]).map((n) => n.pos);
    const c: [number, number, number] = [0, 0, 0];
    for (const p of pts) for (let k = 0; k < 3; k++) c[k] += p[k] / pts.length;
    const d = pts.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])).sort((a, b) => a - b);
    this._frame = { center: c, radius: Math.max(5, d[Math.floor((d.length - 1) * 0.92)] ?? 5) };
    return this._frame;
  }

  get size() {
    return this.nodes.length;
  }

  ancestors(i: number): number[] {
    const out: number[] = [];
    let p = this.nodes[i]?.parent ?? null;
    while (p !== null) {
      out.unshift(p);
      p = this.nodes[p].parent;
    }
    return out;
  }

  /** Root → … → i */
  trail(i: number): number[] {
    return [...this.ancestors(i), i];
  }

  /** Bounding radius of a node and its direct children around the node. */
  local_radius(i: number): number {
    const n = this.nodes[i];
    let r = node_radius(n) * 12;
    const [x, y, z] = n.pos;
    for (const c of n.children) {
      const [cx, cy, cz] = this.nodes[c].pos;
      r = Math.max(r, Math.hypot(cx - x, cy - y, cz - z));
    }
    return r;
  }

  private _radii: Float32Array | null = null;
  /** `local_radius` for every node, computed once (used by per-frame zoom checks). */
  local_radius_cached(i: number): number {
    if (!this._radii) {
      this._radii = new Float32Array(this.size);
      for (let k = 0; k < this.size; k++) this._radii[k] = this.local_radius(k);
    }
    return this._radii[i];
  }

  /**
   * Overview depth: the deepest level such that showing every node down to it
   * stays within the budget (at least the root's children).
   */
  overview_depth(budget: number): number {
    let total = 0;
    let depth = 0;
    for (let d = 0; d < this.depthCounts.length; d++) {
      total += this.depthCounts[d];
      if (total > budget && d > 1) break;
      depth = d;
    }
    return Math.max(1, depth);
  }

  /**
   * Semantic-zoom visibility. A node is visible when it is within the
   * overview depth, when its parent is on the focus trail (so focusing a
   * folder reveals its children), or when it carries uncommitted changes.
   */
  visibility(focus: number, budget = 700): Uint8Array {
    const vis = new Uint8Array(this.size);
    const od = this.overview_depth(budget);
    const expanded = new Set(this.trail(focus));
    for (let i = 0; i < this.size; i++) {
      const n = this.nodes[i];
      if (n.depth <= od || (n.parent !== null && expanded.has(n.parent)) || expanded.has(i)) vis[i] = 1;
    }
    // Uncommitted changes stay visible; reveal their ancestors so the
    // filament path to them exists.
    for (let i = 0; i < this.size; i++) {
      if (this.nodes[i].change) {
        let j: number | null = i;
        while (j !== null && !vis[j]) {
          vis[j] = 1;
          j = this.nodes[j].parent;
        }
      }
    }
    return vis;
  }
}
