import type { SceneModel } from './model';

/**
 * What each view brings out on the map, and what the map is filtered to. Pure: only real changes, real
 * agent activity and Guardian's own answer go in.
 */
export const FILTERS = ['all', 'changed', 'agents', 'risks'] as const;
export type MapFilter = (typeof FILTERS)[number];

/** Files with uncommitted changes. */
export function changed_files(model: SceneModel): number[] {
  return model.nodes.flatMap((n, i) => (n.change && n.kind === 'file' ? [i] : []));
}

/** These stars with every folder above them, so that each can be reached along the silk. */
export function with_folders(model: SceneModel, nodes: Iterable<number>): Set<number> {
  const out = new Set<number>([0]);
  for (const i of nodes) {
    let at: number | null = model.nodes[i] ? i : null;
    while (at !== null && !out.has(at)) {
      out.add(at);
      at = model.nodes[at].parent;
    }
  }
  return out;
}

/** Without what is inside another of them: a protected folder stands for everything in it. */
export function outermost(model: SceneModel, nodes: readonly number[]): number[] {
  const all = new Set(nodes);
  return nodes.filter((i) => !model.ancestors(i).some((a) => all.has(a)));
}

/** On-screen distance under which the agents in a folder share a sphere, and over which they part again. */
export const JOIN_PX = { near: 76, far: 96 } as const;

/**
 * Folders whose agents are so close together on screen that one sphere stands for them. `per_pixel` is the
 * world size of a pixel at a star. The gap between the two limits stops spheres from flickering between both.
 */
export function joined_folders(
  model: SceneModel,
  agentsAt: readonly number[],
  per_pixel: (node: number) => number,
  was: ReadonlySet<number>,
): Set<number> {
  const spread = new Map<number, { count: number; far: number }>();
  for (const i of agentsAt) {
    const p = model.nodes[i]?.pos;
    if (!p) continue;
    for (const folder of model.nodes[i].kind === 'file' ? model.ancestors(i) : model.trail(i)) {
      if (folder === 0) continue; // The repository's own star is Guardian's place.
      const f = model.nodes[folder].pos;
      const s = spread.get(folder) ?? { count: 0, far: 0 };
      s.count++;
      s.far = Math.max(s.far, Math.hypot(p[0] - f[0], p[1] - f[1], p[2] - f[2]));
      spread.set(folder, s);
    }
  }
  const out = new Set<number>();
  for (const [folder, s] of spread)
    if (s.count > 1 && s.far / per_pixel(folder) < (was.has(folder) ? JOIN_PX.far : JOIN_PX.near)) out.add(folder);
  return out;
}

/** Where an agent is drawn: at the outermost joined folder it is in, or its own star. */
export function drawn_at(model: SceneModel, joined: ReadonlySet<number>, node: number): number {
  if (!joined.size) return node;
  return model.trail(node).find((i) => joined.has(i)) ?? node;
}
