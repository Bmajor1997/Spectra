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
export const atLeast = (s: Severity, min: Severity) => SEVERITIES.indexOf(s) >= SEVERITIES.indexOf(min);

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
export interface Audit {
  receipts: Receipt[];
  location: string;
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

const KEEP = 500;

/** Merge newly read activity into the feed, by sequence number, keeping the newest. */
export function mergeActivity(feed: Activity[], incoming: Activity[]): Activity[] {
  const last = feed.at(-1)?.seq ?? 0;
  const fresh = incoming.filter((a) => a.seq > last);
  if (!fresh.length) return feed;
  return [...feed, ...fresh].slice(-KEEP);
}

/** Feed entries matching a category ('' for all) and minimum severity, newest first. */
export function filterActivity(feed: Activity[], category: string, min: Severity): Activity[] {
  return feed.filter((a) => (!category || a.category === category) && atLeast(a.severity, min)).reverse();
}

interface CenterState {
  section: Section;
  feed: Activity[];
  /** Set while the native feed cannot be read. */
  error: string | null;
  go(section: Section): void;
  add(incoming: Activity[]): void;
}

export const useCenter = create<CenterState>((set) => ({
  section: 'Overview',
  feed: [],
  error: null,
  go: (section) => set({ section }),
  add: (incoming) => set((s) => ({ feed: mergeActivity(s.feed, incoming), error: null })),
}));

export const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const stamp = (ms: number) =>
  new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
