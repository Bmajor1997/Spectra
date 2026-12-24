import type { AgentKind } from '../bridge';
import { parseLabel, type TalkInfo } from './talks';
import type { Conversation } from './conversation';
import { GROUP_PAST } from './grouping';

/** Spheres drawn at once; quarantined and working sessions come first, then the most recent. */
export const MAX_SPHERES = 24;

export type SessionState = 'working' | 'idle' | 'stopped' | 'quarantined';

/** What Guardian says about the sessions here (see state/guardian `standing`). */
export interface Standing {
  /** Sessions held after an incident, as CL-01. */
  quarantined: ReadonlySet<string>;
  /** Nothing can start here: this worktree or every agent is stopped. */
  stopped: boolean;
}
export const CLEAR: Standing = { quarantined: new Set(), stopped: false };

/** A run that is still going is never called stopped, whatever was asked for. */
export function sessionState(id: string, working: boolean, standing: Standing): SessionState {
  if (standing.quarantined.has(id)) return 'quarantined';
  return working ? 'working' : standing.stopped ? 'stopped' : 'idle';
}

/** In words, for names and tooltips. */
export const stateText = (p: { state: SessionState; working: boolean }) =>
  p.state === 'quarantined' && p.working ? 'quarantined, still running' : p.state;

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
}

/**
 * Where each agent session of the repository was last observed. A file that is
 * not in the scene (deleted, or created moments ago) is shown at its nearest
 * folder. A session that has touched nothing has no place, so none is drawn:
 * positions are never invented.
 */
export function presences(
  conversations: Iterable<[string, Pick<Conversation, 'place' | 'running' | 'runs'>]>,
  repoId: string | null,
  byPath: ReadonlyMap<string, number>,
  standing: Standing = CLEAR,
): Presence[] {
  if (!repoId) return [];
  const out: { at: number; presence: Presence }[] = [];
  for (const [key, c] of conversations) {
    if (c.place === null || !key.startsWith(repoId + '/')) continue;
    const run = [...c.runs.values()].at(-1);
    const id = key.slice(repoId.length + 1);
    if (!run || !/^[A-Z]+-\d+$/.test(id)) continue;
    let path = c.place;
    let node = byPath.get(path);
    while (node === undefined && path) {
      path = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      node = byPath.get(path);
    }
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
        state: sessionState(id, working, standing),
      },
    });
  }
  return out
    .sort(
      (a, b) =>
        Number(b.presence.state === 'quarantined') - Number(a.presence.state === 'quarantined') ||
        Number(b.presence.working) - Number(a.presence.working) ||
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

/** Each session has its own sphere up to six. Past that, sessions drawn at the same star share one. */
export function marks(list: readonly Presence[], drawn: (node: number) => number = (n) => n): Mark[] {
  if (list.length <= GROUP_PAST) return list.map((p) => ({ ...p, others: [] }));
  const at = new Map<number, Mark>();
  for (const p of list) {
    const node = drawn(p.node);
    const mark = at.get(node);
    if (mark) mark.others.push(p);
    else at.set(node, { ...p, node, others: [] });
  }
  return [...at.values()];
}

/** Files a trail shows: enough to see where a run has been, not its whole history. */
const TRAIL = 8;

/** The files a session's latest run went to, oldest first, each at its last visit. Files not on the map are left out. */
export function trailOf(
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
  /** Guardian holds the message for review: nothing is being carried. */
  held: boolean;
}

/**
 * Who is handing what to whom: the latest turn of each open conversation, and runs started from another
 * session's reply. From the native record only; ended exchanges are not drawn.
 */
export function exchanges(
  talks: readonly Pick<TalkInfo, 'members' | 'state' | 'log'>[],
  active: readonly (readonly [number, { session: { provider: string; slot: number }; parent: number | null }])[],
  conversations: Iterable<[string, Pick<Conversation, 'runs'>]>,
): Exchange[] {
  const out = new Map<string, Exchange>();
  const add = (from: string | undefined, to: string | undefined, held: boolean) => {
    if (!from || !to || from === to || !parseLabel(from) || !parseLabel(to)) return;
    const key = [from, to].sort().join();
    if (!out.has(key) || held) out.set(key, { from, to, held });
  };
  for (const t of talks) {
    if (t.state === 'ended') continue;
    const turn = t.log.at(-1);
    add(turn?.from ?? t.members[0], turn?.to ?? t.members[1], t.state === 'held');
  }
  const owner = new Map<number, string>();
  for (const [key, c] of conversations) for (const run of c.runs.keys()) owner.set(run, key.split('/').at(-1)!);
  for (const [, { session, parent }] of active)
    if (parent !== null) add(owner.get(parent), sessionId(session.provider, session.slot), false);
  return [...out.values()];
}

/** "CL-01", as sessions are named everywhere; null for a provider the map does not draw. */
export function sessionId(provider: string, slot: number): string | undefined {
  const symbol = provider === 'claude-code' ? 'CL' : provider === 'codex' ? 'CX' : null;
  return symbol ? `${symbol}-${String(slot).padStart(2, '0')}` : undefined;
}
