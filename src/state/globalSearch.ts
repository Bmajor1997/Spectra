import type { AgentKind } from '../bridge';
import { incident_of_event, type Incident } from '../guardian/incidents';
import { fuzzy_score } from '../scene/search';

/**
 * Global search (master brief §34) across what Spectra already holds for the
 * open repository: agent sessions and their conversations (this launch),
 * assignments (the Assignment Board) and Guardian incidents (the activity
 * feed). It only reads; choosing a hit navigates there.
 */
type HitKind = 'agent' | 'conversation' | 'assignment' | 'incident';

export type HitTarget =
  | { kind: 'session'; agent: AgentKind; slot: number }
  | { kind: 'mission' }
  | { kind: 'incidents'; incident?: string; at?: number };

export interface Hit {
  kind: HitKind;
  id: string;
  title: string;
  detail?: string;
  score: number;
  target: HitTarget;
}

interface SessionInfo {
  agent: AgentKind;
  slot: number;
  /** For example "Claude Code CL-01". */
  label: string;
  running: boolean;
}
interface MessageInfo {
  agent: AgentKind;
  slot: number;
  label: string;
  id: number;
  at: number;
  /** Who said it: "You", or the agent. */
  from: string;
  text: string;
}
interface AssignmentInfo {
  id: number;
  title: string;
  objective: string;
  status: string;
}
export interface IncidentInfo {
  seq: number;
  event: string;
  atMs: number;
  category: string;
  severity: string;
  outcome: string;
  actor: string;
  resource: string;
}

export interface Sources {
  sessions: SessionInfo[];
  messages: MessageInfo[];
  assignments: AssignmentInfo[];
  incidents: IncidentInfo[];
  /** Open security risks (state/lens `useOpenRisks`), worst first. */
  risks: readonly Pick<Incident, 'id' | 'title' | 'severity' | 'changed'>[];
}

/** Hits of each kind shown at most. */
const PER_KIND = 5;
const SNIPPET = 110;

const words = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);
/** Every word of the query appears in the text (case ignored). */
const all_words = (text: string, ws: string[]) => {
  const t = text.toLowerCase();
  return ws.every((w) => t.includes(w));
};

/** A short, single-line excerpt around the first query word. */
export function snippet(text: string, query: string, max = SNIPPET): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  const at = Math.max(0, one.toLowerCase().indexOf(words(query)[0] ?? ''));
  const start = Math.max(0, Math.min(at - Math.floor(max / 3), one.length - max));
  return `${start > 0 ? '…' : ''}${one.slice(start, start + max).trim()}${start + max < one.length ? '…' : ''}`;
}

/** Incidents are Guardian events that are severe or about containment. */
export const is_incident = (a: Pick<IncidentInfo, 'severity' | 'category'>) =>
  a.severity === 'high' || a.severity === 'critical' || /incident|quarantine|emergency|violation/i.test(a.category);

export function global_search(src: Sources, query: string, per = PER_KIND): Hit[] {
  const q = query.trim();
  if (!q) return [];
  const ws = words(q);
  const out: Hit[] = [];

  const sessions = src.sessions
    .map((s) => ({ s, m: fuzzy_score(q, s.label) }))
    .filter((x) => x.m)
    .sort((a, b) => b.m!.score - a.m!.score)
    .slice(0, per);
  for (const { s, m } of sessions)
    out.push({
      kind: 'agent',
      id: `session-${s.agent}-${s.slot}`,
      title: `${s.label} session`,
      detail: s.running ? 'running' : undefined,
      score: m!.score,
      target: { kind: 'session', agent: s.agent, slot: s.slot },
    });

  const assignments = src.assignments
    .map((a) => {
      const onTitle = fuzzy_score(q, a.title);
      const inText = all_words(`${a.title} ${a.objective}`, ws);
      return { a, score: onTitle ? onTitle.score + 10 : inText ? 5 : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((x, y) => y.score - x.score)
    .slice(0, per);
  for (const { a, score } of assignments)
    out.push({
      kind: 'assignment',
      id: `assignment-${a.id}`,
      title: `Assignment ${a.id}: ${a.title}`,
      detail: all_words(a.objective, ws) && !all_words(a.title, ws) ? snippet(a.objective, q) : a.status,
      score,
      target: { kind: 'mission' },
    });

  const risks = src.risks.filter((r) => all_words(`${r.title} ${r.severity} risk ${(r.changed ?? []).join(' ')}`, ws));
  for (const r of risks.slice(0, per))
    out.push({
      kind: 'incident',
      id: `risk-${r.id}`,
      title: snippet(r.title, q),
      detail: `${r.severity} security risk${r.changed?.length ? ` · ${r.changed[0]}` : ''}`.slice(0, SNIPPET),
      score: 6,
      target: { kind: 'incidents', incident: r.id },
    });

  const incidents = src.incidents
    .filter(is_incident)
    .filter((a) => all_words(`${a.category} ${a.outcome} ${a.actor} ${a.resource} ${a.severity}`, ws))
    .sort((a, b) => b.atMs - a.atMs)
    .slice(0, per);
  for (const a of incidents)
    out.push({
      kind: 'incident',
      id: `incident-${a.seq}`,
      title: `${a.category}: ${a.outcome}`,
      detail: `${a.actor} · ${a.severity} · ${a.resource}`.slice(0, SNIPPET),
      score: 5,
      target: { kind: 'incidents', incident: incident_of_event(a), at: a.atMs },
    });

  const messages = src.messages
    .filter((m) => all_words(m.text, ws))
    .sort((a, b) => b.at - a.at)
    .slice(0, per);
  for (const m of messages)
    out.push({
      kind: 'conversation',
      id: `message-${m.agent}-${m.slot}-${m.id}`,
      title: snippet(m.text, q),
      detail: `${m.from} · ${m.label}`,
      score: 5,
      target: { kind: 'session', agent: m.agent, slot: m.slot },
    });

  return out;
}

/** `r0123…/CL-02` → Claude Code slot 2 (the agent console's own conversation keys). */
export function parse_session_key(key: string, repoId: string): { agent: AgentKind; slot: number } | null {
  if (!key.startsWith(repoId + '/')) return null;
  const m = /^(CL|CX)-(\d{1,3})$/.exec(key.slice(repoId.length + 1));
  if (!m) return null;
  return { agent: m[1] === 'CL' ? 'claude-code' : 'codex', slot: Number(m[2]) };
}
