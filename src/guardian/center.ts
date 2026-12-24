/**
 * Guardian security center: native data shapes and the pure logic the page
 * uses. Every value comes from a native command (src-tauri/src/center.rs,
 * guardian_control, relay_talks); nothing is simulated.
 */
import { create } from 'zustand';

export type Severity = 'informational' | 'low' | 'moderate' | 'high' | 'critical';
export const SEVERITIES: Severity[] = ['informational', 'low', 'moderate', 'high', 'critical'];
/** Shown with a word and a glyph, never by colour alone. */
export const SEVERITY: Record<Severity, { label: string; glyph: string }> = {
  informational: { label: 'Informational', glyph: '○' },
  low: { label: 'Low', glyph: '◇' },
  moderate: { label: 'Moderate', glyph: '◆' },
  high: { label: 'High', glyph: '▲' },
  critical: { label: 'Critical', glyph: '⬢' },
};
/** The severities an open risk can have, lowest first. */
export const LEVELS = ['low', 'moderate', 'high', 'critical'] as const;
export type Level = (typeof LEVELS)[number];
export const at_least = (s: Severity, min: Severity) => SEVERITIES.indexOf(s) >= SEVERITIES.indexOf(min);

export interface Activity {
  seq: number;
  atMs: number;
  event: string;
  category: string;
  severity: Severity;
  outcome: string;
  actor: string;
  resource: string;
  /** Repository key the event names, if any. */
  repo: string | null;
}
export interface PendingInfo {
  title: string;
  risk: 'moderate' | 'high' | 'critical';
  initiator: string;
  expiresInMs: number;
}
interface Receipt {
  atMs: number;
  event: string;
  category: string;
  severity: Severity;
  outcome: string;
  subject: string;
}
/** The journal compared with its checkpoint in the OS key store (spectra_core::guardian::anchor). */
type AnchorState =
  | { state: 'unchecked' }
  | { state: 'unavailable'; reason: string }
  | { state: 'matches'; records: number }
  | { state: 'mismatch'; reason: string; records: number };
export type AnchorView = AnchorState & { store: string | null };
export interface Audit {
  receipts: Receipt[];
  location: string;
  /** null until the first check, a few seconds after launch. */
  anchor: AnchorView | null;
}

/** What Audit History says about the key-store checkpoint, and how serious it is. */
export function describe_anchor(a: AnchorView | null): { severity: Severity; text: string } {
  const store = a?.store ?? 'the OS key store';
  if (!a || a.state === 'unchecked')
    return { severity: 'informational', text: 'Key-store checkpoint: not checked yet in this launch.' };
  switch (a.state) {
    case 'matches':
      return {
        severity: 'informational',
        text: `Key-store checkpoint matches: receipt ${a.records} is checkpointed in ${store}. A rewrite of the journal before that point would be detected.`,
      };
    case 'unavailable':
      return {
        severity: 'moderate',
        text: `No key-store checkpoint: ${a.reason}. Tamper evidence relies on the journal files alone, which can be rewritten together.`,
      };
    case 'mismatch':
      return {
        severity: 'critical',
        text: `The journal does not match its checkpoint in ${store}. ${a.reason} Preserve the audit folder before changing anything.`,
      };
  }
}
export interface Policies {
  operations: { operation: string; decision: string; session: string }[];
  screening: { rule: string; isolated: Severity; unsandboxed: Severity; examples: string[] }[];
  protected: string[];
  organization: {
    state: 'none' | 'active' | 'locked';
    path: string | null;
    organization: string | null;
    problem: string | null;
    rules: string[];
    expectedPath: string | null;
  };
  /** The operating-system account Spectra runs as. */
  developer: string;
}

export const SECTIONS = [
  'Overview',
  'Live Activity',
  'Threats and Incidents',
  'Authorizations',
  'Agent Monitoring',
  'Audit History',
  'Quarantine and Recovery',
  'Security Policies',
] as const;
export type Section = (typeof SECTIONS)[number];

/**
 * The new layout's five Guardian sections. Each shows whole sections of the list above,
 * so every section, and every link to one, is still there.
 */
export const GUARDIAN_GROUPS: readonly { label: string; sections: readonly Section[] }[] = [
  { label: 'Now', sections: ['Overview', 'Live Activity'] },
  { label: 'Approvals', sections: ['Authorizations'] },
  { label: 'Incidents', sections: ['Threats and Incidents', 'Quarantine and Recovery'] },
  { label: 'Limits and rules', sections: ['Agent Monitoring', 'Security Policies'] },
  { label: 'Audit', sections: ['Audit History'] },
];
export const group_of = (s: Section) => GUARDIAN_GROUPS.find((g) => g.sections.includes(s)) ?? GUARDIAN_GROUPS[0];

const KEEP = 500;

/** Merge newly read activity into the feed, by sequence number, keeping the newest. */
export function merge_activity(feed: Activity[], incoming: Activity[]): Activity[] {
  const last = feed.at(-1)?.seq ?? 0;
  const fresh = incoming.filter((a) => a.seq > last);
  if (!fresh.length) return feed;
  const all = [...feed, ...fresh];
  // A stop that was not confirmed stays known for as long as its run may go on (state/guardian).
  return [...all.slice(0, -KEEP).filter((a) => a.event === 'signal-unconfirmed'), ...all.slice(-KEEP)];
}

/** Feed entries matching a category ('' for all) and minimum severity, newest first. */
export function filter_activity(feed: Activity[], category: string, min: Severity): Activity[] {
  return feed.filter((a) => (!category || a.category === category) && at_least(a.severity, min)).reverse();
}

interface CenterState {
  section: Section;
  /** The incident a link pointed at (guardian/incidents), so that its card comes into view. */
  incident: string | null;
  /** When what the link is about happened: a session's name, and a finding's words, can stand for a later one. */
  asOf: number | null;
  feed: Activity[];
  /** Set while the native feed cannot be read. */
  error: string | null;
  go(section: Section, incident?: string | null, asOf?: number): void;
  add(incoming: Activity[]): void;
}

export const useCenter = create<CenterState>((set) => ({
  section: 'Overview',
  incident: null,
  asOf: null,
  feed: [],
  error: null,
  go: (section, incident = null, asOf) => set({ section, incident, asOf: asOf ?? null }),
  add: (incoming) => set((s) => ({ feed: merge_activity(s.feed, incoming), error: null })),
}));

export const format_time = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const format_date_time = (ms: number) =>
  new Date(ms).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
