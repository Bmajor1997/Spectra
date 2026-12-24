import type { SceneModel } from './model';
import { stable_number } from './model';

/**
 * Geometry for the Radiant Amber Silk web.
 *
 * Each parent→child connection becomes a smooth cubic Bézier filament whose
 * bend direction and magnitude derive from the child's stable id, so the web
 * is organic but identical between sessions. Filaments are emitted as
 * camera-facing ribbons (2 vertices per sample) into one merged buffer; the
 * vertex shader expands them, so thousands of filaments cost one draw call.
 */
export interface SilkBuffers {
  /** Sample centre positions (xyz) – 2 vertices per sample. */
  position: Float32Array;
  /** Curve tangent at each sample (xyz). */
  tangent: Float32Array;
  /** x: side (−1/+1), y: t along filament [0,1], z: per-edge seed, w: width. */
  params: Float32Array;
  /** x: parent node index, y: child node index (for reveal/heat lookup). */
  ends: Float32Array;
  index: Uint32Array;
  edgeCount: number;
}

export function link_segments(kind: string): number {
  return kind === 'file' ? 10 : 18;
}

function link_width(parentDepth: number, childKind: string): number {
  if (childKind === 'file') return 0.028;
  return Math.max(0.04, 0.095 * Math.pow(0.78, parentDepth));
}

function curve_point(p0: number, p1: number, p2: number, p3: number, t: number) {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}
function curve_slope(p0: number, p1: number, p2: number, p3: number, t: number) {
  const u = 1 - t;
  return 3 * u * u * (p1 - p0) + 6 * u * t * (p2 - p1) + 3 * t * t * (p3 - p2);
}

/** Control points for the filament ending at `child`. */
function control_points(model: SceneModel, child: number): number[][] {
  const n = model.nodes[child];
  const a = model.nodes[n.parent!].pos;
  const b = n.pos;
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(d[0], d[1], d[2]) || 1;
  const dir = d.map((v) => v / len);
  // Perpendicular basis.
  const helper = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const t1 = [
    helper[1] * dir[2] - helper[2] * dir[1],
    helper[2] * dir[0] - helper[0] * dir[2],
    helper[0] * dir[1] - helper[1] * dir[0],
  ];
  const tl = Math.hypot(t1[0], t1[1], t1[2]) || 1;
  const u = t1.map((v) => v / tl);
  const v = [dir[1] * u[2] - dir[2] * u[1], dir[2] * u[0] - dir[0] * u[2], dir[0] * u[1] - dir[1] * u[0]];
  const ang = stable_number(n.id, 7) * Math.PI * 2;
  const bend = (0.1 + 0.18 * stable_number(n.id, 8)) * len;
  const twist = (stable_number(n.id, 9) - 0.5) * 0.6;
  const off = (s: number) => [
    (Math.cos(ang + s) * u[0] + Math.sin(ang + s) * v[0]) * bend,
    (Math.cos(ang + s) * u[1] + Math.sin(ang + s) * v[1]) * bend,
    (Math.cos(ang + s) * u[2] + Math.sin(ang + s) * v[2]) * bend,
  ];
  const o1 = off(0);
  const o2 = off(twist);
  return [
    a,
    [a[0] + d[0] * 0.3 + o1[0], a[1] + d[1] * 0.3 + o1[1], a[2] + d[2] * 0.3 + o1[2]],
    [a[0] + d[0] * 0.72 + o2[0] * 0.8, a[1] + d[1] * 0.72 + o2[1] * 0.8, a[2] + d[2] * 0.72 + o2[2] * 0.8],
    b,
  ];
}

export function build_links(model: SceneModel): SilkBuffers {
  let samples = 0;
  let edges = 0;
  for (const n of model.nodes) {
    if (n.parent === null) continue;
    samples += link_segments(n.kind) + 1;
    edges++;
  }
  const vcount = samples * 2;
  const position = new Float32Array(vcount * 3);
  const tangent = new Float32Array(vcount * 3);
  const params = new Float32Array(vcount * 4);
  const ends = new Float32Array(vcount * 2);
  const index = new Uint32Array((samples - edges) * 6);
  let vi = 0;
  let ii = 0;
  model.nodes.forEach((n, child) => {
    if (n.parent === null) return;
    const [p0, p1, p2, p3] = control_points(model, child);
    const segs = link_segments(n.kind);
    const seed = stable_number(n.id, 3);
    const width = link_width(model.nodes[n.parent].depth, n.kind);
    const base = vi;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const pos = [0, 1, 2].map((k) => curve_point(p0[k], p1[k], p2[k], p3[k], t));
      const tan = [0, 1, 2].map((k) => curve_slope(p0[k], p1[k], p2[k], p3[k], t));
      for (const side of [-1, 1]) {
        position.set(pos, vi * 3);
        tangent.set(tan, vi * 3);
        params.set([side, t, seed, width], vi * 4);
        ends.set([n.parent, child], vi * 2);
        vi++;
      }
      if (s < segs) {
        const a = base + s * 2;
        index.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], ii);
        ii += 6;
      }
    }
  });
  return { position, tangent, params, ends, index, edgeCount: edges };
}
