import type { SceneModel } from './model';

/**
 * Which stars get a label, in priority order. The projector places labels in
 * this order and lower-priority labels yield on collision, so the order is
 * the policy:
 *
 *  1. what the user is pointing at or has selected
 *  2. stars with problems, then stars with live activity
 *  3. the focused folder and its trail
 *  4. the focused folder's children, largest first
 *  5. contents of folders the user opened
 *
 * The cap keeps the overlay calm; interaction and problems are never capped.
 */
export function label_priority(
  model: SceneModel,
  opts: {
    focus: number;
    selected: number | null;
    hovered: number | null;
    showLabels: boolean;
    problems?: readonly number[];
    active?: readonly number[];
    expanded?: ReadonlySet<number>;
    cap?: number;
    /** The map is filtered to these: a star that is not drawn has no name. */
    only?: ReadonlySet<number> | null;
    /** Stars the open view marks; named like problems. */
    marked?: readonly number[];
  },
): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  const add = (i: number | null | undefined) => {
    if (i === null || i === undefined || seen.has(i) || !model.nodes[i]) return;
    if (opts.only && !opts.only.has(i) && i !== opts.selected) return;
    seen.add(i);
    out.push(i);
  };
  add(opts.hovered);
  add(opts.selected);
  opts.problems?.forEach(add);
  opts.marked?.forEach(add);
  if (!opts.showLabels) return out;
  const cap = out.length + (opts.cap ?? (opts.focus === 0 ? 14 : 28));
  const room = () => out.length < cap;
  for (const i of opts.active ?? []) if (room()) add(i);
  const f = model.nodes[opts.focus];
  add(0);
  for (const i of model.trail(opts.focus).slice(1)) if (room()) add(i);
  const by_size = (a: number, b: number) =>
    model.nodes[b].files - model.nodes[a].files || model.nodes[a].name.localeCompare(model.nodes[b].name);
  // At the overview, folders carry the structure; inside a folder, files matter too.
  const kids = f.children.filter((c) => opts.focus !== 0 || model.nodes[c].kind !== 'file').sort(by_size);
  for (const c of kids) if (room()) add(c);
  for (const p of opts.expanded ?? []) {
    for (const c of [...(model.nodes[p]?.children ?? [])].sort(by_size)) if (room()) add(c);
  }
  // A filtered map is small: name what it was filtered to.
  if (opts.only) for (const i of opts.only) if (model.nodes[i]?.kind === 'file' && room()) add(i);
  return out;
}
