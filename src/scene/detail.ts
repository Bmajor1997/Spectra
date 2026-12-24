import type { SceneModel } from './model';

/**
 * Level-of-detail policy for the spatial view.
 *
 * Everything here is pure and deterministic so it can be unit-tested and
 * benchmarked without a GPU. The renderer calls these at a throttled rate,
 * never per node per frame.
 */

/** Universe: structure only. Focus: the focused subtree stands out. Detail: every star. */
export type VizMode = 'universe' | 'focus' | 'detail';
export type Density = 'sparse' | 'balanced' | 'dense';

/** Star budget for the overview, by density. */
export const DENSITY_BUDGET: Record<Density, number> = { sparse: 320, balanced: 700, dense: 1800 };

/**
 * Semantic zoom: a folder opens when the camera comes within `enter` × its
 * local radius and closes only beyond `exit` × (exit > enter). The gap is the
 * hysteresis band: hovering at a boundary never makes stars flicker.
 */
export const ZOOM = { enter: 2.6, exit: 3.6 } as const;

/** Cap on stars revealed by camera proximity, so zooming into a huge folder stays interactive. */
const ZOOM_REVEAL_CAP = 6000;

/**
 * Folders the camera is close enough to open, with hysteresis against the
 * previous result. Only folders whose own star is already shown can open, so
 * the reveal grows outward along the hierarchy as the camera approaches.
 */
export function zoom_expansion(
  model: SceneModel,
  camera: readonly [number, number, number],
  previous: ReadonlySet<number>,
  shown: ArrayLike<number>,
): Set<number> {
  const candidates: { i: number; score: number }[] = [];
  const [cx, cy, cz] = camera;
  for (let i = 0; i < model.size; i++) {
    const n = model.nodes[i];
    if (n.kind === 'file' || n.children.length === 0) continue;
    if (!(shown[i] > 0)) continue;
    const r = model.local_radius_cached(i);
    const d = Math.hypot(n.pos[0] - cx, n.pos[1] - cy, n.pos[2] - cz);
    const limit = (previous.has(i) ? ZOOM.exit : ZOOM.enter) * r;
    if (d < limit) candidates.push({ i, score: d / r });
  }
  // Nearest (relative to size) first, until the reveal budget is spent.
  candidates.sort((a, b) => a.score - b.score);
  const out = new Set<number>();
  let revealed = 0;
  for (const { i } of candidates) {
    const k = model.nodes[i].children.length;
    if (revealed + k > ZOOM_REVEAL_CAP && out.size > 0) break;
    out.add(i);
    revealed += k;
  }
  return out;
}

/**
 * Which stars are shown. Starts from the semantic-zoom base (overview depth,
 * focus trail, uncommitted changes), then applies the mode, camera-opened
 * folders, folders the user expanded, and nodes with live activity. Anything
 * shown keeps its ancestors shown, so every star is reachable along the silk.
 */
export function visible_set(
  model: SceneModel,
  opts: {
    focus: number;
    mode: VizMode;
    density: Density;
    zoomOpen?: ReadonlySet<number>;
    expanded?: ReadonlySet<number>;
    active?: Iterable<number>;
    /** The map is filtered: these stars and nothing else, whatever the mode (see scene/lens `with_folders`). */
    only?: ReadonlySet<number> | null;
    /** The file the user went to: shown even when the filter leaves it out. */
    selected?: number | null;
    /** Overrides the density budget (tests, benchmarks). */
    budget?: number;
  },
): Uint8Array {
  if (opts.only) {
    const vis = new Uint8Array(model.size);
    for (const i of opts.only) if (i < model.size) vis[i] = 1;
    // Where the user is stays on screen, so that nothing they opened disappears.
    reveal_path(model, vis, opts.focus);
    if (opts.selected != null) reveal_path(model, vis, opts.selected);
    return vis;
  }
  if (opts.mode === 'detail') return new Uint8Array(model.size).fill(1);
  const budget = opts.budget ?? DENSITY_BUDGET[opts.density];
  // Universe keeps the camera from opening folders; structure stays legible.
  const vis = model.visibility(opts.focus, opts.mode === 'universe' ? Math.min(budget, 400) : budget);
  const open = (set?: ReadonlySet<number>) => {
    if (!set) return;
    for (const p of set) for (const c of model.nodes[p]?.children ?? []) vis[c] = 1;
  };
  if (opts.mode !== 'universe') open(opts.zoomOpen);
  open(opts.expanded);
  if (opts.active) for (const i of opts.active) reveal_path(model, vis, i);
  // Children of opened folders keep their trail.
  for (const set of [opts.zoomOpen, opts.expanded]) if (set) for (const p of set) reveal_path(model, vis, p);
  return vis;
}

function reveal_path(model: SceneModel, vis: Uint8Array, i: number) {
  let j: number | null = i;
  while (j !== null && j < model.size) {
    vis[j] = 1;
    j = model.nodes[j].parent;
  }
}

/**
 * Contextual prominence (0..1) for stars and silk. The path to what the user
 * is looking at, and the focused subtree, keep full prominence; the rest
 * recedes — strongly in Focus mode, gently otherwise. Overview keeps the
 * hierarchy readable by fading deep filaments slightly.
 */
export function node_emphasis(
  model: SceneModel,
  opts: {
    focus: number;
    selected: number | null;
    mode: VizMode;
    /** What the open view is about: these stand out and the rest recedes (see scene/lens `with_folders`). */
    lit?: ReadonlySet<number> | null;
  },
): Float32Array {
  const out = new Float32Array(model.size);
  if (opts.lit) {
    out.fill(0.2);
    for (const i of opts.lit) if (i < model.size) out[i] = model.nodes[i].kind === 'file' ? 1 : 0.7;
    if (opts.selected !== null) for (const i of model.trail(opts.selected)) out[i] = 1;
    return out;
  }
  const rest = opts.mode === 'focus' ? 0.22 : opts.mode === 'universe' ? 0.75 : 0.55;
  if (opts.focus === 0 && opts.selected === null) {
    for (let i = 0; i < model.size; i++) out[i] = Math.max(rest, 1 - 0.09 * model.nodes[i].depth);
    return out;
  }
  out.fill(rest);
  const mark = (i: number, v: number) => (out[i] = Math.max(out[i], v));
  // The focused subtree.
  const stack = [opts.focus];
  while (stack.length) {
    const i = stack.pop()!;
    const d = model.nodes[i].depth - model.nodes[opts.focus].depth;
    mark(i, Math.max(rest, 1 - 0.12 * d));
    stack.push(...model.nodes[i].children);
  }
  for (const i of model.trail(opts.focus)) mark(i, 1);
  if (opts.selected !== null) for (const i of model.trail(opts.selected)) mark(i, 1);
  return out;
}
