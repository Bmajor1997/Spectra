import type { Incident } from '../guardian/incidents';
import { LEVELS, type Level } from '../guardian/center';
import type { SceneModel } from './model';

/**
 * Where open security risks are shown on the map, and how many there are. Pure, and worked out once for each change of
 * the risks or of what is drawn, never each frame. A risk is one incident: it counts once wherever it is counted,
 * however many files it touches and however many scans reported it.
 */
export interface Tally {
  /** Worst first. */
  ids: readonly string[];
  counts: Readonly<Record<Level, number>>;
  worst: Level;
}
export interface RiskMark extends Tally {
  node: number;
  /** On the file itself. Otherwise it stands for files inside that are not drawn: nothing is wrong with the folder. */
  direct: boolean;
}

export const rank = (l: Level) => LEVELS.indexOf(l) + 1;
/** Worst first, then the longest open; those without a time last. */
export const byWorst = (a: Incident, b: Incident) =>
  rank(b.severity) - rank(a.severity) || (a.since ?? Infinity) - (b.since ?? Infinity) || a.id.localeCompare(b.id);

/** The files a risk is about, as far as they are known. */
export const filesOf = (i: Incident): readonly string[] => i.changed ?? [];

export function tally(risks: Iterable<Incident>): Tally | null {
  const each = new Map<string, Incident>();
  for (const r of risks) each.set(r.id, r);
  const list = [...each.values()].sort(byWorst);
  if (!list.length) return null;
  const counts = { low: 0, moderate: 0, high: 0, critical: 0 };
  for (const r of list) counts[r.severity]++;
  return { ids: list.map((r) => r.id), counts, worst: list[0].severity };
}

/** The node of a path, or of the nearest folder above it that exists: a file may be gone or ignored. */
export function nodeAt(model: SceneModel, path: string): number {
  for (let p = path; p; p = p.slice(0, Math.max(0, p.lastIndexOf('/')))) {
    const i = model.byPath.get(p);
    if (i !== undefined) return i;
  }
  return 0;
}

/** What to mark when only `shown` nodes are drawn: each file itself, else the nearest folder above it that is. */
export function riskMarks(model: SceneModel, risks: readonly Incident[], shown: (node: number) => boolean): RiskMark[] {
  const at = new Map<number, { risks: Incident[]; direct: boolean }>();
  const known = new Map<string, number>();
  for (const r of risks)
    for (const path of filesOf(r)) {
      let node = known.get(path);
      if (node === undefined) {
        node = nodeAt(model, path);
        while (!shown(node) && model.nodes[node].parent !== null) node = model.nodes[node].parent!;
        known.set(path, node);
      }
      const m = at.get(node) ?? { risks: [], direct: false };
      m.risks.push(r);
      m.direct ||= model.nodes[node].path === path;
      at.set(node, m);
    }
  return [...at]
    .map(([node, m]) => ({ node, direct: m.direct, ...tally(m.risks)! }))
    .sort((a, b) => rank(b.worst) - rank(a.worst) || b.ids.length - a.ids.length || a.node - b.node);
}

const within = (folder: string) => (p: string) => folder === '' || p === folder || p.startsWith(`${folder}/`);

/** Every risk in a file or anywhere inside a folder, whatever is drawn. */
export function risksIn(model: SceneModel, risks: readonly Incident[], node: number): Incident[] {
  const inside = within(model.nodes[node].path);
  return risks.filter((r) => filesOf(r).some(inside));
}

/** The file of a risk that a label at `node` stands for: a quarantine has one label for each of its files. */
export const fileAt = (model: SceneModel, risk: Incident, node: number): string | undefined =>
  filesOf(risk).find(within(model.nodes[node].path));

/**
 * Beacons too close together on screen are one, at the place of the worst. `spots`: worst first. The gap between
 * the two limits stops them from flickering between one and two. Returns which beacon speaks for each.
 */
export function joinBeacons(
  spots: readonly { node: number; x: number; y: number }[],
  was: ReadonlyMap<number, number>,
  limit: { near: number; far: number },
): Map<number, number> {
  const out = new Map<number, number>();
  const leaders: { node: number; x: number; y: number }[] = [];
  for (const s of spots) {
    const to = leaders.find(
      (l) => Math.hypot(l.x - s.x, l.y - s.y) < (was.get(s.node) === l.node ? limit.far : limit.near),
    );
    out.set(s.node, to ? to.node : s.node);
    if (!to) leaders.push(s);
  }
  return out;
}

const plural = (n: number) => (n === 1 ? '1 risk' : `${n} risks`);
export const cap = (l: Level) => l[0].toUpperCase() + l.slice(1);

/** "2 critical, 1 low": every severity there is, worst first. */
export const countsText = (counts: Readonly<Record<Level, number>>) =>
  [...LEVELS]
    .reverse()
    .filter((l) => counts[l])
    .map((l) => `${counts[l]} ${l}`)
    .join(', ');

/** What a label says. `near`: there is room for the whole of it. `places`: beacons it speaks for. */
export function labelOf(m: Tally & { direct: boolean }, near: boolean, places = 1): string {
  const n = m.ids.length;
  if (places > 1) return `${plural(n)} in ${places} places · ${cap(m.worst)}`;
  if (!m.direct)
    return near
      ? `${n} unresolved ${n === 1 ? 'risk' : 'risks'} inside · ${cap(m.worst)}`
      : `${plural(n)} · ${cap(m.worst)}`;
  if (n > 1) return near ? `Security Risk: ${cap(m.worst)} · ${n} unresolved` : `${plural(n)} · ${cap(m.worst)}`;
  return near ? `Security Risk: ${cap(m.worst)}` : `${cap(m.worst)} Risk`;
}
