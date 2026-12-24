import type { TimelineEntry, TimelineSource } from '../bridge';

export interface TimelineFilter {
  /** Empty means every category. */
  categories: ReadonlySet<string>;
  sources: ReadonlySet<TimelineSource>;
  /** Empty means everyone. */
  actor: string;
  /** Case-insensitive text in the summary, outcome, path, actor or category. */
  query: string;
}

export const SOURCES: readonly TimelineSource[] = ['observed', 'reported', 'verified'];

export const SOURCE_LABEL: Record<TimelineSource, string> = {
  observed: 'Observed by Spectra',
  reported: 'Reported by an agent',
  verified: 'Verified',
};

export const ALL: TimelineFilter = { categories: new Set(), sources: new Set(SOURCES), actor: '', query: '' };

/** Matching entries, newest first. */
export function filter_entries(entries: readonly TimelineEntry[], f: TimelineFilter): TimelineEntry[] {
  const q = f.query.trim().toLowerCase();
  const out: TimelineEntry[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (f.categories.size && !f.categories.has(e.category)) continue;
    if (!f.sources.has(e.source)) continue;
    if (f.actor && e.actor !== f.actor) continue;
    if (q && ![e.summary, e.outcome, e.path ?? '', e.actor, e.category].some((t) => t.toLowerCase().includes(q)))
      continue;
    out.push(e);
  }
  return out;
}

/** Distinct values of a field, sorted, for filter menus. */
export function distinct_values(entries: readonly TimelineEntry[], key: 'category' | 'actor'): string[] {
  return [...new Set(entries.map((e) => e[key]))].sort();
}

/** Group label for an entry's day in the reader's locale. */
export function day_label(atMs: number, today = new Date()): string {
  const d = new Date(atMs);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return 'Today';
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (same(d, y)) return 'Yesterday';
  return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

const SEVERE = new Set(['high', 'critical']);
export const is_severe = (e: TimelineEntry) => SEVERE.has(e.severity);
