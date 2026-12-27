import { create } from 'zustand';
import type { SessionState } from '../agents/presence';
import type { TimelineEntry, TimelineSource } from '../bridge';
import { LEVELS } from '../guardian/center';
import type { Incident } from '../guardian/incidents';
import { is_release } from './guardian';

/**
 * Replay over the activity timeline (brief §30). Everything here is derived
 * from retained timeline entries: nothing is re-run, re-sent or written, and
 * what the record does not hold is reported as missing rather than filled in.
 */

export const SPEEDS = [1, 2, 4, 8, 16] as const;
const MIN_MS = 120;
const MAX_MS = 1500;
/** A pause longer than this between two entries is shown as a gap in the record. */
export const GAP_MS = 30 * 60 * 1000;

/** Delay before showing entry `i + 1`: the recorded gap, clamped so long pauses stay watchable, then sped up. */
export function step_delay(entries: readonly TimelineEntry[], i: number, speed: number): number {
  const gap = (entries[i + 1]?.atMs ?? 0) - (entries[i]?.atMs ?? 0);
  return Math.round(Math.min(MAX_MS, Math.max(MIN_MS, gap)) / Math.max(1, speed));
}

const SEVERE = new Set(['high', 'critical']);
const KEY_CATEGORIES = new Set(['Incident', 'Quarantine', 'Recovery', 'Emergency stop', 'Policy violation']);
const KEY_EVENTS = new Set([
  'process-success',
  'process-incomplete',
  'process-failed',
  'interrupt-exit',
  'launch-failed',
  'assignment-verified',
  'git-branch-changed',
  'git-head-moved',
]);

/** Entries worth jumping to: incidents, run outcomes, failed checks, verifications, git moves. */
export function is_significant(e: TimelineEntry): boolean {
  if (SEVERE.has(e.severity) || KEY_CATEGORIES.has(e.category) || KEY_EVENTS.has(e.event)) return true;
  return e.event === 'check-ended' && e.outcome !== 'Passed';
}

/** The next (dir 1) or previous (dir -1) significant entry from `i`, or -1. */
export function next_significant(entries: readonly TimelineEntry[], i: number, dir: 1 | -1): number {
  for (let k = i + dir; k >= 0 && k < entries.length; k += dir) if (is_significant(entries[k])) return k;
  return -1;
}

/** The agent run an entry belongs to: its own field, or "run #N" in a journal summary. */
export function run_of(e: TimelineEntry): number | undefined {
  if (e.run !== undefined) return e.run;
  const m = /\brun #(\d+)/.exec(e.summary);
  return m ? Number(m[1]) : undefined;
}

/** Entries by the chosen actors only (all when none is chosen), oldest first. */
export function by_actors(entries: readonly TimelineEntry[], actors: ReadonlySet<string>): TimelineEntry[] {
  return actors.size ? entries.filter((e) => actors.has(e.actor)) : [...entries];
}

interface FileState {
  path: string;
  outcome: string;
  source: TimelineSource;
  actor: string;
  atMs: number;
}

interface RunState {
  run: number;
  actor: string;
  status: 'requested' | 'running' | 'completed' | 'incomplete' | 'failed' | 'stopped' | 'not started';
  messages: number;
}

interface AssignmentState {
  id: number;
  /** Rebuilt from recorded actions; null until an action names one. */
  status: string | null;
  history: { atMs: number; outcome: string; detail: string }[];
}

interface Reconstruction {
  files: FileState[];
  runs: RunState[];
  checks: TimelineEntry[];
  incidents: TimelineEntry[];
  assignments: AssignmentState[];
}

const STATUS_AFTER: Record<string, string> = {
  Start: 'Active',
  Resume: 'Active',
  Reopen: 'Active',
  Pause: 'Paused',
  Cancel: 'Cancelled',
  Complete: 'Completed',
  Verify: 'Verified',
};

const RUN_STATUS: Record<string, RunState['status']> = {
  'launch-request': 'requested',
  'relay-request': 'requested',
  'launch-approved': 'running',
  'relay-approved': 'running',
  'process-success': 'completed',
  'process-incomplete': 'incomplete',
  'process-failed': 'failed',
  'interrupt-exit': 'stopped',
  'launch-failed': 'not started',
};

/** Whether an entry is about something done to its file. A scan that names a file has not touched it. */
export const changes_file = (e: TimelineEntry): e is TimelineEntry & { path: string } => !!e.path && !e.event.startsWith('risk-');

/** What the record says up to and including entry `i`. Most recent first in each list. */
export function state_at(entries: readonly TimelineEntry[], i: number): Reconstruction {
  const files = new Map<string, FileState>();
  const runs = new Map<number, RunState>();
  const assignments = new Map<number, AssignmentState>();
  const checks: TimelineEntry[] = [];
  const incidents: TimelineEntry[] = [];
  for (let k = 0; k <= Math.min(i, entries.length - 1); k++) {
    const e = entries[k];
    if (changes_file(e)) files.set(e.path, { path: e.path, outcome: e.outcome, source: e.source, actor: e.actor, atMs: e.atMs });
    const run = run_of(e);
    if (run !== undefined && e.category !== 'Assignment' && e.category !== 'Policy violation') {
      const r = runs.get(run) ?? { run, actor: e.actor, status: 'requested', messages: 0 };
      if (RUN_STATUS[e.event]) r.status = RUN_STATUS[e.event];
      if (e.event === 'agent-message') r.messages++;
      if (e.event === 'file-reported' || e.event === 'agent-message')
        r.status = r.status === 'requested' ? 'running' : r.status;
      runs.set(run, r);
    }
    if (e.event === 'check-ended') checks.push(e);
    if (SEVERE.has(e.severity) || KEY_CATEGORIES.has(e.category)) incidents.push(e);
    const a = /\bassignment (\d+)\b(?:[^:]*: (.*))?/.exec(e.summary);
    if (a && e.event.startsWith('assignment-')) {
      const id = Number(a[1]);
      const s = assignments.get(id) ?? { id, status: null, history: [] };
      const detail = a[2] ?? '';
      if (e.event === 'assignment-created') s.status = 'Planned';
      const action = detail.split(/\s/)[0];
      if (e.event === 'assignment-verified') s.status = 'Verified';
      else if (e.event === 'assignment-state' && STATUS_AFTER[action]) s.status = STATUS_AFTER[action];
      s.history.push({ atMs: e.atMs, outcome: e.outcome, detail });
      assignments.set(id, s);
    }
  }
  const newest = <T extends { atMs: number }>(xs: T[]) => xs.sort((a, b) => b.atMs - a.atMs);
  return {
    files: newest([...files.values()]),
    runs: [...runs.values()].sort((a, b) => b.run - a.run),
    checks: checks.reverse(),
    incidents: incidents.reverse(),
    assignments: [...assignments.values()].sort((a, b) => b.id - a.id),
  };
}

/** Messages a run's agent wrote up to entry `i`, oldest first. */
export function messages_at(entries: readonly TimelineEntry[], i: number, run: number): TimelineEntry[] {
  return entries.slice(0, i + 1).filter((e) => e.event === 'agent-message' && run_of(e) === run);
}

/** Pauses in the record longer than `GAP_MS`, as [index after the gap, length in ms]. */
export function gaps(entries: readonly TimelineEntry[]): Map<number, number> {
  const out = new Map<number, number>();
  for (let k = 1; k < entries.length; k++) {
    const d = entries[k].atMs - entries[k - 1].atMs;
    if (d > GAP_MS) out.set(k, d);
  }
  return out;
}

export const format_span = (ms: number) =>
  ms >= 86_400_000
    ? `${Math.round(ms / 86_400_000)} d`
    : ms >= 3_600_000
      ? `${Math.round(ms / 3_600_000)} h`
      : `${Math.round(ms / 60_000)} min`;

/** An agent as the record has it at one moment. */
export interface PastAgent {
  /** CL-01, CX-02, … */
  id: string;
  /** The last file it reported; none, no place on the map. */
  path: string | null;
  state: SessionState;
  note: string;
}
/** Guardian as the record has it: only what an entry says. */
export interface PastGuardian {
  level: 'ready' | 'monitoring' | 'warning' | 'halted';
  text: string;
}

const RUN_TO_STATE: Record<RunState['status'], SessionState> = {
  requested: 'waiting',
  running: 'working',
  completed: 'completed',
  incomplete: 'failed',
  failed: 'failed',
  stopped: 'stopped',
  'not started': 'failed',
};

/** The agents and Guardian up to and including entry `i`, from the record alone and never from what runs now. */
export function agents_at(entries: readonly TimelineEntry[], i: number): { agents: PastAgent[]; guardian: PastGuardian } {
  const path = new Map<string, string>();
  const held = new Map<string, string>();
  // By agent and run: numbers start again at 1 with each launch of Spectra.
  const runs = new Map<string, { run: number; state: SessionState; note: string }>();
  const latest = new Map<string, string>();
  const started = new Set<number>();
  const launching = new Map<string, number>();
  let everywhere = false;
  let here = false;
  for (let k = 0; k <= Math.min(i, entries.length - 1); k++) {
    const e = entries[k];
    if (e.event === 'global-pause') everywhere = true;
    else if (e.event === 'resume-consent') everywhere = false;
    else if (e.event === 'worktree-paused' || e.event === 'hold-high') here = true;
    else if (is_release(e)) {
      here = false;
      held.clear();
    }
    if (!/^(CL|CX)-\d{2,3}$/.test(e.actor)) continue;
    if (e.event === 'quarantine') held.set(e.actor, e.summary);
    if (e.path) path.set(e.actor, e.path);
    // A start that failed after it was approved names no run: it is the one approved just before.
    const approved = launching.get(e.actor);
    launching.delete(e.actor);
    const run = run_of(e) ?? (e.event === 'launch-failed' ? approved : undefined);
    if (run === undefined || e.category === 'Assignment' || e.category === 'Policy violation') continue;
    if (e.event === 'launch-approved' || e.event === 'relay-approved') {
      // The same number again: Spectra was started anew, and nothing of the launch before still runs.
      if (started.has(run)) {
        started.clear();
        for (const r of runs.values())
          if (r.state === 'working') Object.assign(r, { state: 'unknown', note: `run #${r.run}, no end in the record` });
      }
      started.add(run);
      launching.set(e.actor, run);
      // Nothing starts while a stop is in force: one that ended with Spectra itself has no entry of its own.
      everywhere = here = false;
    }
    const key = `${e.actor}/${run}`;
    const status = RUN_STATUS[e.event] ?? (e.event === 'agent-message' || e.event === 'file-reported' ? 'running' : null);
    const known = runs.get(key);
    // A late report does not start an ended run again.
    if (status && !(known && !RUN_STATUS[e.event] && known.state !== 'waiting'))
      runs.set(key, { run, state: RUN_TO_STATE[status], note: `run #${run}, ${status}, in the record` });
    if (runs.has(key)) latest.set(e.actor, key);
  }
  const agents = [...new Set([...path.keys(), ...held.keys(), ...latest.keys()])].sort().map((id): PastAgent => {
    const run = runs.get(latest.get(id) ?? '');
    const why = held.get(id);
    return {
      id,
      path: path.get(id) ?? null,
      state: why !== undefined ? 'quarantined' : (run?.state ?? 'unknown'),
      note: why ?? run?.note ?? 'the record names no run',
    };
  });
  const active = [...runs.values()].filter((r) => r.state === 'working').length;
  return {
    agents,
    guardian: held.size
      ? { level: 'warning', text: `${held.size} quarantined at this point in the record` }
      : everywhere || here
        ? { level: 'halted', text: 'agents were stopped at this point in the record' }
        : active
          ? {
              level: 'monitoring',
              text: `${active} agent run${active === 1 ? '' : 's'} open at this point in the record`,
            }
          : { level: 'ready', text: 'no agent run open at this point in the record' },
  };
}

/** Security risks open at entry `i`, as the record has them: those found before it begins are not in it. */
export function risks_at(entries: readonly TimelineEntry[], i: number): Incident[] {
  const open: Incident[] = [];
  for (let k = 0; k <= Math.min(i, entries.length - 1); k++) {
    const e = entries[k];
    if (!e.path || !e.event.startsWith('risk-')) continue;
    // Two alike in one file are two.
    const at = open.findIndex((r) => r.title === e.summary && r.changed?.[0] === e.path);
    if (e.event === 'risk-resolved') {
      if (at >= 0) open.splice(at, 1);
    } else
      open.push({
        id: `past:${k}|${e.path}`,
        kind: 'finding',
        severity: LEVELS.find((l) => l === e.severity) ?? 'moderate',
        since: e.atMs,
        title: e.summary,
        why: [e.summary],
        session: null,
        running: [],
        run: null,
        changed: [e.path],
        outside: [],
        complete: true,
        events: [],
      });
  }
  return open;
}

/**
 * What Replay marks in the 3D view: the files the record names up to the
 * cursor, and the one at the cursor. Live Explorer reads it only while the
 * Replay workspace is shown.
 */
interface PlaybackMarks {
  files: ReadonlyMap<string, TimelineSource>;
  current: string | null;
  agents: readonly PastAgent[];
  /** Null until a record is read. */
  guardian: PastGuardian | null;
  risks: readonly Incident[];
  set(
    files: ReadonlyMap<string, TimelineSource>,
    current: string | null,
    then?: { agents: readonly PastAgent[]; guardian: PastGuardian },
    risks?: readonly Incident[],
  ): void;
  clear(): void;
}

export const usePlaybackMarks = create<PlaybackMarks>((set) => ({
  files: new Map(),
  current: null,
  agents: [],
  guardian: null,
  risks: [],
  set: (files, current, then, risks = []) =>
    set({ files, current, agents: then?.agents ?? [], guardian: then?.guardian ?? null, risks }),
  clear: () => set({ files: new Map(), current: null, agents: [], guardian: null, risks: [] }),
}));
