import type { AgentKind } from '../bridge';
import { parse_label, type TalkInfo } from './talks';
import type { Conversation, Entry } from './conversation';
import { GROUP_PAST } from './grouping';

/** Spheres drawn at once; quarantined and working sessions come first, then the most recent. */
export const MAX_SPHERES = 24;

/**
 * What a session is doing, for the map and the title bar. Each comes from a record Spectra holds: the run's own
 * events and exit, Guardian's report, or a conversation Spectra carries (see `session_view`).
 */
export type SessionState =
  | 'working'
  | 'idle'
  | 'waiting'
  | 'communicating'
  | 'blocked'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'quarantined'
  | 'unknown';

/** What Guardian says about the sessions here (see state/guardian `standing`). */
export interface Standing {
  /** Sessions held after an incident, as CL-01, with the reason. */
  quarantined: ReadonlyMap<string, string>;
  /** Every agent is stopped, in every repository. */
  stopped: boolean;
  /** Only this worktree is. */
  paused: boolean;
  /** Guardian's report could not be read: whether a session is held or stopped is not known. */
  unknown: boolean;
}
export const CLEAR: Standing = { quarantined: new Map(), stopped: false, paused: false, unknown: false };

/** Everything besides the session's own record that its state depends on. */
export interface Facts {
  standing: Standing;
  /** Exchanges between agents that are open now. */
  exchanges: readonly Exchange[];
  /** Agents whose message was carried moments ago. */
  meetings: readonly Meeting[];
  now: number;
}
export const NO_FACTS: Facts = { standing: CLEAR, exchanges: [], meetings: [], now: 0 };

/** How long a finished run is shown as completed before the session is simply idle. */
export const COMPLETED_MS = 20_000;

type SessionRecord = Pick<Conversation, 'running' | 'runs'> & Partial<Pick<Conversation, 'asking' | 'entries'>>;

const partner = (x: { from: string; to: string }, id: string) => (x.from === id ? x.to : x.to === id ? x.from : null);

/**
 * The state of one session and, where there is more to say, why. What Guardian enforces comes first; a run that is
 * still going is never called stopped, whatever was asked for.
 */
export function session_view(
  id: string,
  c: SessionRecord,
  facts: Facts = NO_FACTS,
): { state: SessionState; note: string } {
  const { standing } = facts;
  const working = c.running().length > 0;
  const incident = standing.quarantined.get(id);
  if (incident !== undefined) return { state: 'quarantined', note: working ? `still running · ${incident}` : incident };
  const open = facts.exchanges.filter((x) => partner(x, id));
  const held = open.find((x) => x.held);
  if (held) return { state: 'blocked', note: `Guardian holds the reply of ${held.from} to ${parse_label(held.to) ? held.to : 'you'}` };
  const met = facts.meetings.find((m) => partner(m, id));
  if (met) return { state: 'communicating', note: `with ${partner(met, id)}` };
  if (working)
    return c.asking ? { state: 'waiting', note: `for permission: ${c.asking}` } : { state: 'working', note: '' };
  if (standing.unknown) return { state: 'unknown', note: 'Guardian’s status cannot be read' };
  if (standing.stopped) return { state: 'stopped', note: 'all agents are stopped' };
  if (standing.paused) return { state: 'paused', note: 'this worktree is stopped' };
  const turn = open.find((x) => x.talk && x.from === id);
  if (turn) return { state: 'waiting', note: `for ${turn.to} to answer` };
  const last = [...c.runs.values()].at(-1);
  if (last?.status === 'failed') {
    const why = c.entries?.filter((e) => e.kind === 'error' && e.runId === last.runId).at(-1)?.text;
    return { state: 'failed', note: why ? why.split('\n')[0].slice(0, 160) : 'its last run failed' };
  }
  if (last?.status === 'incomplete') return { state: 'failed', note: 'its last run was refused some actions' };
  if (last?.status === 'stopped') return { state: 'stopped', note: 'its last run was stopped' };
  if (last?.status === 'done' && facts.now - (last.endedAt ?? 0) < COMPLETED_MS)
    return { state: 'completed', note: 'its run ended. Verify the changes separately' };
  return { state: 'idle', note: '' };
}

/** In words, for names and tooltips. */
export const state_text = (p: { state: SessionState; working: boolean }) =>
  p.state === 'quarantined' && p.working ? 'quarantined, still running' : p.state;

/** States a shared sphere never hides: each such session keeps its own. */
const SOLO: ReadonlySet<SessionState> = new Set(['quarantined', 'failed', 'blocked', 'unknown', 'communicating']);

/** Whether an agent can share its core with others near it. */
export const can_share = (p: Pick<Presence, 'state'>) => !SOLO.has(p.state);

/** One agent session's place in the 3D view. */
export interface Presence {
  key: string;
  /** CL-01, CX-02, …: identity never rests on colour alone. */
  id: string;
  agent: AgentKind;
  slot: number;
  node: number;
  working: boolean;
  state: SessionState;
  /** Why, where the state alone does not say it. */
  note: string;
}

/** A path's star, or that of the nearest folder that has one. */
function nearest_node(path: string, byPath: ReadonlyMap<string, number>): number | undefined {
  let node = byPath.get(path);
  while (node === undefined && path) {
    path = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    node = byPath.get(path);
  }
  return node;
}

/** The agents of a recorded moment (state/playback `agents_at`), placed on today's map. */
export function past_presences(
  list: readonly { id: string; path: string | null; state: SessionState; note: string }[],
  repoId: string | null,
  byPath: ReadonlyMap<string, number>,
): Presence[] {
  const placed = list.flatMap(({ id, path, state, note }) => {
    const who = parse_label(id);
    const node = path === null ? undefined : nearest_node(path, byPath);
    if (!who || node === undefined) return [];
    return [{ key: `${repoId}/${id}`, id, ...who, node, working: state === 'working', state, note }];
  });
  return placed.sort((a, b) => draw_priority(b) - draw_priority(a)).slice(0, MAX_SPHERES);
}

/** Which are drawn when there are too many: quarantined ones, then working ones. */
const draw_priority = (p: Presence) => (p.state === 'quarantined' ? 2 : p.working ? 1 : 0);

/**
 * Where each agent session of the repository was last observed. A file that is
 * not in the scene (deleted, or created moments ago) is shown at its nearest
 * folder. A session that has touched nothing has no place, so none is drawn:
 * positions are never invented.
 */
export function presences(
  conversations: Iterable<[string, SessionRecord & Pick<Conversation, 'place'>]>,
  repoId: string | null,
  byPath: ReadonlyMap<string, number>,
  facts: Facts = NO_FACTS,
): Presence[] {
  if (!repoId) return [];
  const out: { at: number; presence: Presence }[] = [];
  for (const [key, c] of conversations) {
    if (c.place === null || !key.startsWith(repoId + '/')) continue;
    const run = [...c.runs.values()].at(-1);
    const id = key.slice(repoId.length + 1);
    if (!run || !/^[A-Z]+-\d+$/.test(id)) continue;
    const node = nearest_node(c.place, byPath);
    if (node === undefined) continue;
    const working = c.running().length > 0;
    out.push({
      at: run.startedAt,
      presence: {
        key,
        id,
        agent: run.agent,
        slot: Number(id.split('-')[1]),
        node,
        working,
        ...session_view(id, c, facts),
      },
    });
  }
  return out
    .sort(
      (a, b) =>
        draw_priority(b.presence) - draw_priority(a.presence) ||
        b.at - a.at ||
        a.presence.key.localeCompare(b.presence.key),
    )
    .slice(0, MAX_SPHERES)
    .map((x) => x.presence);
}

/** What is drawn for one or more sessions. */
export interface Mark extends Presence {
  /** The other sessions at the same star, when they share this mark. */
  others: Presence[];
}

/**
 * Each session has its own sphere up to six. Past that, sessions drawn at the same star share one, but only with
 * others that are as well as they are: stopped ones are together, and a held or failed one stands alone.
 */
export function group_presences(list: readonly Presence[], drawn: (node: number) => number = (n) => n): Mark[] {
  if (list.length <= GROUP_PAST) return list.map((p) => ({ ...p, others: [] }));
  const at = new Map<string, Mark>();
  // One that nobody joined stays at its own file.
  const own = new Map<Mark, number>();
  for (const p of list) {
    if (!can_share(p)) {
      at.set(p.key, { ...p, others: [] });
      continue;
    }
    const node = drawn(p.node);
    const key = `${node}|${p.state === 'stopped' || p.state === 'paused' ? p.state : ''}`;
    const mark = at.get(key);
    if (mark) mark.others.push(p);
    else {
      const alone: Mark = { ...p, node, others: [] };
      at.set(key, alone);
      own.set(alone, p.node);
    }
  }
  for (const [m, node] of own) if (!m.others.length) m.node = node;
  return [...at.values()];
}

/** Who a shared sphere stands for: "CL ×3 · CX ×2". */
export function group_summary(m: Mark): string {
  const n = (agent: AgentKind) => [m, ...m.others].filter((p) => p.agent === agent).length;
  return [
    ['CL', n('claude-code')],
    ['CX', n('codex')],
  ]
    .flatMap(([who, count]) => (count ? [`${who} ×${count}`] : []))
    .join(' · ');
}

/** Files a session went to after entry `after`, in order, for its core to follow. Your own saves are in its transcript too. */
export function visited_files(
  entries: readonly Entry[],
  byPath: ReadonlyMap<string, number>,
  after: number,
): { nodes: number[]; last: number } {
  const nodes: number[] = [];
  let i = entries.length;
  while (i > 0 && entries[i - 1].id > after) i--;
  for (; i < entries.length; i++) {
    const { kind, path, speaker } = entries[i];
    const node = kind === 'file' && path && speaker !== 'human' ? byPath.get(path) : undefined;
    if (node !== undefined && nodes.at(-1) !== node) nodes.push(node);
  }
  return { nodes, last: entries.at(-1)?.id ?? after };
}

/** Files a trail shows: enough to see where a run has been, not its whole history. */
const TRAIL = 8;

/** The files a session's latest run went to, oldest first, each at its last visit. Files not on the map are left out. */
export function recent_files(
  c: Pick<Conversation, 'entries' | 'runs'>,
  byPath: ReadonlyMap<string, number>,
  max = TRAIL,
): number[] {
  const run = [...c.runs.keys()].at(-1);
  const out: number[] = [];
  for (let i = c.entries.length - 1; i >= 0 && out.length < max; i--) {
    const e = c.entries[i];
    if (e.kind !== 'file' || e.runId !== run || !e.path) continue;
    const node = byPath.get(e.path);
    if (node !== undefined && !out.includes(node)) out.unshift(node);
  }
  return out;
}

/** An exchange between two sessions that is going on now. */
export interface Exchange {
  from: string;
  to: string;
  /** Guardian holds the message for review: nothing is being carried. `to` is then who it answers, maybe the developer. */
  held: boolean;
  /** A conversation that goes back and forth, and not a single handoff. */
  talk: boolean;
  /** Names the message, so that each one is noticed once. */
  message: string;
  /** The run that answers it. */
  run: number;
}

/** Two agents between whom a message was just carried. */
export interface Meeting {
  from: string;
  to: string;
  message: string;
}

/**
 * Who is handing what to whom: the latest turn of each open conversation, and runs started from another
 * session's reply. From the native record only; ended exchanges are not drawn.
 */
export function exchanges(
  talks: readonly Pick<TalkInfo, 'id' | 'members' | 'state' | 'log'>[],
  active: readonly (readonly [number, { session: { provider: string; slot: number }; parent: number | null }])[],
  conversations: Iterable<[string, Pick<Conversation, 'runs'>]>,
): Exchange[] {
  const out = new Map<string, Exchange>();
  const add = (from: string | undefined, to: string | undefined, held: boolean, talk: boolean, message: string, run: number) => {
    if (!from || !to || from === to || !parse_label(from) || !(parse_label(to) || held)) return;
    const key = [from, to].sort().join();
    if (!out.has(key) || held) out.set(key, { from, to, held, talk, message, run });
  };
  for (const t of talks) {
    if (t.state === 'ended') continue;
    const turn = t.log.at(-1);
    // Before the first turn nothing was carried yet.
    if (!turn) continue;
    // What Guardian holds is not in the log: it is the answer to the last turn that was carried.
    const held = t.state === 'held';
    add(held ? turn.to : turn.from, held ? turn.from : turn.to, held, true, `talk ${t.id}/${t.log.length}`, turn.run);
  }
  const owner = new Map<number, string>();
  for (const [key, c] of conversations) for (const run of c.runs.keys()) owner.set(run, key.split('/').at(-1)!);
  for (const [run, { session, parent }] of active)
    if (parent !== null) add(owner.get(parent), session_id(session.provider, session.slot), false, false, `run ${run}`, run);
  return [...out.values()];
}

/**
 * Messages carried since the last look. On the first look (`seen` null) only one whose run started moments ago is
 * news (`fresh`): the first message to an agent is what starts the looking.
 */
export function new_meetings(
  seen: ReadonlySet<string> | null,
  now: readonly Exchange[],
  fresh: (run: number) => boolean = () => false,
): Meeting[] {
  return now
    .filter((x) => !x.held && (seen ? !seen.has(x.message) : fresh(x.run)))
   .map(({ from, to, message }) => ({ from, to, message }));
}

/** "CL-01", as sessions are named everywhere; null for a provider the map does not draw. */
export function session_id(provider: string, slot: number): string | undefined {
  const symbol = provider === 'claude-code' ? 'CL' : provider === 'codex' ? 'CX' : null;
  return symbol ? `${symbol}-${String(slot).padStart(2, '0')}` : undefined;
}
