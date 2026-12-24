import type { SceneNode } from '../bridge/types';

export interface SearchHit {
  index: number;
  score: number;
  /** Character positions in `path` that matched, for highlighting. */
  matches: number[];
}

/**
 * Subsequence fuzzy match over the path with bonuses for basename matches,
 * contiguous runs and segment starts. Returns null when not all query
 * characters are found in order.
 */
export function fuzzy_score(query: string, path: string): { score: number; matches: number[] } | null {
  const q = query.toLowerCase().replace(/\\/g, '/');
  const p = path.toLowerCase();
  if (!q) return null;
  const baseStart = p.lastIndexOf('/') + 1;
  let qi = 0;
  let score = 0;
  let prev = -2;
  const matches: number[] = [];
  for (let i = 0; i < p.length && qi < q.length; i++) {
    if (p[i] !== q[qi]) continue;
    let s = 1;
    if (i === prev + 1) s += 4;
    if (i === 0 || p[i - 1] === '/' || p[i - 1] === '.' || p[i - 1] === '_' || p[i - 1] === '-') s += 3;
    if (i >= baseStart) s += 2;
    score += s;
    matches.push(i);
    prev = i;
    qi++;
  }
  if (qi < q.length) return null;
  // Prefer shorter paths and exact basename hits.
  const base = p.slice(baseStart);
  if (base === q) score += 25;
  else if (base.startsWith(q)) score += 12;
  score -= p.length * 0.02;
  return { score, matches };
}

export function search(nodes: SceneNode[], query: string, limit = 30): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const hits: SearchHit[] = [];
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].kind === 'root') continue;
    const r = fuzzy_score(q, nodes[i].path);
    if (r) hits.push({ index: i, score: r.score, matches: r.matches });
  }
  hits.sort((a, b) => b.score - a.score || nodes[a.index].path.localeCompare(nodes[b.index].path));
  return hits.slice(0, limit);
}
