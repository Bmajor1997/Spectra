import type { HistoryRecord, RelayLogEntry, TimelineEntry } from '../bridge';
import { changes_file } from './playback';

/** The recorded past, sorted into History's tabs. Everything here is derived; nothing is changed. */

export interface PastConversation {
  /** "<repository>/CL-01" */
  key: string;
  /** Lines saved by earlier launches, then this launch's. */
  records: HistoryRecord[];
  /** How many of them are from earlier launches. */
  earlier: number;
}

/** Every conversation with a recorded line, the most recent first. */
export function past_conversations(
  repoId: string,
  saved: ReadonlyMap<string, readonly HistoryRecord[]> | undefined,
  live: Iterable<[string, readonly HistoryRecord[]]>,
): PastConversation[] {
  const out = new Map<string, PastConversation>();
  for (const [key, records] of saved ?? [])
    if (records.length) out.set(key, { key, records: [...records], earlier: records.length });
  for (const [key, records] of live) {
    if (!key.startsWith(`${repoId}/`) || !records.length) continue;
    const before = out.get(key);
    out.set(key, { key, records: [...(before?.records ?? []), ...records], earlier: before?.earlier ?? 0 });
  }
  return [...out.values()].sort((a, b) => b.records.at(-1)!.at - a.records.at(-1)!.at || a.key.localeCompare(b.key));
}

/** The newest line that has the text, or null. */
export function last_match(records: readonly HistoryRecord[], query: string): HistoryRecord | null {
  const q = query.trim().toLowerCase();
  for (let i = records.length - 1; i >= 0; i--)
    if (records[i].text.toLowerCase().includes(q) || records[i].path?.toLowerCase().includes(q)) return records[i];
  return null;
}

export interface FilePast {
  path: string;
  /** Newest first. */
  entries: TimelineEntry[];
  /** Who, the most recent first. */
  actors: string[];
}

/** What is recorded about each file, the one that changed last first. */
export function file_histories(entries: readonly TimelineEntry[]): FilePast[] {
  const files = new Map<string, FilePast>();
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (!changes_file(e)) continue;
    let f = files.get(e.path);
    if (!f) files.set(e.path, (f = { path: e.path, entries: [], actors: [] }));
    f.entries.push(e);
    if (!f.actors.includes(e.actor)) f.actors.push(e.actor);
  }
  return [...files.values()];
}

/** Timeline events that record an answer to a request or a change of what is allowed, not the request itself. */
const DECIDED = new Set([
  'operation-approved',
  'operation-session-grant',
  'operation-denied',
  'operation-expired',
  'operation-refused-by-policy',
  'session-grants-revoked',
  'launch-approved',
  'launch-denied',
  'launch-over-ceiling',
  'blocked',
  'sharing-blocked',
  'relay-approved',
  'talk-open',
  'talk-denied',
  'group-open',
  'group-denied',
  'group-continue',
  'group-note',
  'talk-turn-refused',
  'controlled-consent',
  'controlled-denied',
  'cell-consent',
  'cell-denied',
  'assignment-created',
  'assignment-widened',
  'assignment-denied',
  'assignment-verified',
  'assignment-run-refused',
  'assignment-relay-refused',
  'release-hold',
  'resume-consent',
  // Not the consent before it: this one says what changed.
  'policy-changed',
  'audit-anchor-accept',
]);

/** Approvals, denials and refusals, newest first. */
export const past_decisions = (entries: readonly TimelineEntry[]) => entries.filter((e) => DECIDED.has(e.event)).reverse();

/** Handoff decisions of this launch and of earlier ones, each once, newest first. */
export function handoffs(now: readonly RelayLogEntry[], saved: readonly RelayLogEntry[]): RelayLogEntry[] {
  const ids = new Set(now.map((e) => e.id));
  return [...now, ...saved.filter((e) => !ids.has(e.id))].sort((a, b) => (b.decided ?? b.at) - (a.decided ?? a.at));
}
