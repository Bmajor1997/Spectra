/**
 * Assignment Board (master brief §18, §19, §25): data shapes from the native
 * commands in src-tauri/src/assignments.rs and the pure logic the board uses.
 * Validation, permissions and status changes are decided natively; the checks
 * here only give early feedback in the form.
 */
import type { AgentKind } from '../bridge/types';

type Status = 'planned' | 'active' | 'paused' | 'completed' | 'verified' | 'cancelled';
export type Column = 'planned' | 'active' | 'blocked' | 'completed' | 'verified' | 'paused' | 'cancelled';
export type Level = 'observer' | 'controlled' | 'supervised' | 'collaborative' | 'delegated';
export type Priority = 'low' | 'normal' | 'high' | 'urgent';
export type Role = 'work' | 'verify';
type Outcome = 'succeeded' | 'incomplete' | 'failed' | 'stopped' | 'interrupted';
export type Action = 'start' | 'pause' | 'resume' | 'cancel' | 'complete' | 'reopen' | 'verify';

export interface Participant {
  provider: AgentKind;
  slot: number;
}
interface RunRecord {
  run: number;
  launch: number;
  who: Participant;
  role: Role;
  startedMs: number;
  endedMs: number | null;
  outcome: Outcome | null;
  outsideScope: string[];
}
export interface Card {
  id: number;
  title: string;
  objective: string;
  participants: Participant[];
  scope: string[];
  level: Level;
  dependsOn: number[];
  priority: Priority;
  status: Status;
  owner: string;
  createdMs: number;
  updatedMs: number;
  completedMs: number | null;
  runs: RunRecord[];
  history: { atMs: number; what: string }[];
  /** Every session that ever ran a work run here (kept after its records are dropped). */
  workers?: Participant[];
  column: Column;
  blockedBy: number[];
  verifiedBy: number | null;
}
export interface BoardView {
  items: Card[];
  /** This launch of Spectra; runs from other launches have no transcript here. */
  launch: number;
}
export interface Draft {
  title: string;
  objective: string;
  participants: Participant[];
  scope: string[];
  level: Level;
  dependsOn: number[];
  priority: Priority;
}

/** Board columns in reading order; Paused and Cancelled are listed after. */
export const COLUMNS: { id: Column; label: string }[] = [
  { id: 'planned', label: 'Planned' },
  { id: 'active', label: 'Active' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'completed', label: 'Completed' },
  { id: 'verified', label: 'Verified' },
  { id: 'paused', label: 'Paused' },
  { id: 'cancelled', label: 'Cancelled' },
];
export const PRIORITY: Record<Priority, { label: string; glyph: string; rank: number }> = {
  urgent: { label: 'Urgent', glyph: '▲▲', rank: 0 },
  high: { label: 'High', glyph: '▲', rank: 1 },
  normal: { label: 'Normal', glyph: '■', rank: 2 },
  low: { label: 'Low', glyph: '▽', rank: 3 },
};
/** A level's rules as the native side defines and enforces them (`Level::rules`). */
export interface LevelInfo {
  level: Level;
  supported: boolean;
  summary: string;
  readOnly: boolean;
  isolatedOnly: boolean;
  handoffs: boolean;
  conversations: boolean;
  /** Why it cannot be chosen on this computer, if it cannot. */
  unavailable: string | null;
}
export const LEVEL_LABEL: Record<Level, string> = {
  observer: 'Observer',
  controlled: 'Controlled',
  supervised: 'Supervised',
  collaborative: 'Collaborative',
  delegated: 'Delegated',
};

/** Execution and communication rules, stated separately (they are authorized separately). */
export function level_facts(l: LevelInfo): { execution: string; communication: string } {
  const execution = l.readOnly
    ? 'Read-only runs: launched with the CLI’s own read-only setting and stopped if one reports changing a file.'
    : l.isolatedOnly
      ? 'Runs only in Guardian’s offline profile: a copy of the repository, no network, no access to your worktree.'
      : 'Runs in your worktree, unsandboxed: agents’ own permission settings apply.';
  const communication = !l.handoffs
    ? 'No agent-to-agent communication.'
    : l.conversations
      ? 'Handoffs approved one at a time; conversations between participants approved once.'
      : 'Handoffs approved one at a time; no agent conversations.';
  return { execution: `${execution} Each run is approved by you.`, communication };
}

export const session_label = (p: Participant) => `${p.provider === 'codex' ? 'CX' : 'CL'}-${String(p.slot).padStart(2, '0')}`;
const same_session = (a: Participant, b: Participant) => a.provider === b.provider && a.slot === b.slot;

/** Cards of one column, most urgent first, then most recently changed. */
export function in_column(items: readonly Card[], column: Column) {
  return items
    .filter((c) => c.column === column)
    .sort((a, b) => PRIORITY[a.priority].rank - PRIORITY[b.priority].rank || b.updatedMs - a.updatedMs);
}

/** Parse "CX-01, CL-2" into participants; returns an error for anything else. */
export function parse_participants(text: string): Participant[] | string {
  const out: Participant[] = [];
  for (const raw of text.split(/[\s,]+/).filter(Boolean)) {
    const m = /^(CX|CL)-?(\d{1,3})$/i.exec(raw);
    const slot = m ? Number(m[2]) : 0;
    if (!m || slot < 1) return `Not a session: ${raw}. Use CX-01 for Codex or CL-01 for Claude Code.`;
    const p: Participant = {
      provider: m[1].toUpperCase() === 'CX' ? 'codex' : 'claude-code',
      slot,
    };
    if (out.some((o) => same_session(o, p))) return `${session_label(p)} is listed twice.`;
    out.push(p);
  }
  if (!out.length) return 'Name at least one session, such as CX-01.';
  if (out.length > 6) return 'At most 6 sessions can take part.';
  return out;
}

/** One path per line or comma; "." is the whole repository. */
export function parse_scope(text: string): string[] | string {
  const out = [
    ...new Set(
      text
        .split(/[\n,]+/)
        .map((s) => s.trim().replace(/\\/g, '/'))
        .filter(Boolean),
    ),
  ];
  if (!out.length) return 'Give at least one path, or . for the whole repository.';
  if (out.length > 32) return 'At most 32 paths.';
  const bad = out.find((s) => s.startsWith('/') || s.includes(':') || s.split('/').includes('..'));
  return bad ? `Not a path inside the repository: ${bad}` : out;
}

export function progress(c: Card) {
  const work = c.runs.filter((r) => r.role === 'work');
  return {
    running: c.runs.filter((r) => r.outcome === null).length,
    succeeded: work.filter((r) => r.outcome === 'succeeded').length,
    incomplete: work.filter((r) => r.outcome === 'incomplete').length,
    failed: work.filter((r) => r.outcome === 'failed' || r.outcome === 'interrupted').length,
    outside: [...new Set(c.runs.flatMap((r) => r.outsideScope))],
  };
}

/** The status changes the board offers for a card; the native side re-checks each. */
export function actions(c: Card): { action: Action; label: string }[] {
  const running = c.runs.some((r) => r.outcome === null);
  const blocked = c.blockedBy.length > 0;
  const out: { action: Action; label: string }[] = [];
  if (c.status === 'planned' && !blocked) out.push({ action: 'start', label: 'Start' });
  if (c.status === 'paused' && !blocked) out.push({ action: 'resume', label: 'Resume' });
  if (c.status === 'active') out.push({ action: 'pause', label: 'Pause' });
  if (c.status === 'active' && !running) out.push({ action: 'complete', label: 'Mark work completed' });
  if (c.status === 'completed' && verification(c)) out.push({ action: 'verify', label: 'Accept verification' });
  if (c.status === 'completed' || c.status === 'verified') out.push({ action: 'reopen', label: 'Reopen' });
  if (c.status !== 'cancelled' && c.status !== 'verified') out.push({ action: 'cancel', label: 'Cancel' });
  return out;
}

/** Mirrors `Assignment::did_work`: a participant now, or any session that ran work here. */
export function did_work(c: Card, who: Participant) {
  return (
    c.participants.some((p) => same_session(p, who)) ||
    (c.workers ?? []).some((p) => same_session(p, who)) ||
    c.runs.some((r) => r.role === 'work' && same_session(r.who, who))
  );
}

/** Mirrors the native rule: a successful verify run, after completion, by a session that did no work. */
export function verification(c: Card) {
  if (c.completedMs === null) return undefined;
  const done = c.completedMs;
  return [...c.runs]
    .reverse()
    .find((r) => r.role === 'verify' && r.outcome === 'succeeded' && r.startedMs >= done && !did_work(c, r.who));
}

/** Who may start a run of this role now, or why nobody can. */
export function runnable(c: Card, role: Role): string | null {
  if (role === 'work') {
    if (c.status !== 'active') return 'Start the assignment first.';
    if (c.blockedBy.length) return `Blocked by assignment ${c.blockedBy.join(', ')}.`;
    return null;
  }
  if (c.status !== 'completed') return 'Mark the work completed before asking for verification.';
  return null;
}
