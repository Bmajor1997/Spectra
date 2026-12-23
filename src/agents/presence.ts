import type { AgentKind } from '../bridge';
import type { Conversation } from './conversation';
import { GROUP_PAST } from './grouping';

/** Spheres drawn at once; working sessions come first, then the most recent. */
export const MAX_SPHERES = 24;

/** One agent session's place in the 3D view. */
export interface Presence {
  key: string;
  /** CL-01, CX-02, …: identity never rests on colour alone. */
  id: string;
  agent: AgentKind;
  slot: number;
  node: number;
  working: boolean;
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
    out.push({
      at: run.startedAt,
      presence: { key, id, agent: run.agent, slot: Number(id.split('-')[1]), node, working: c.running().length > 0 },
    });
  }
  return out
    .sort(
      (a, b) =>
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

/** Each session has its own sphere up to six. Past that, sessions at the same star share one. */
export function marks(list: readonly Presence[]): Mark[] {
  if (list.length <= GROUP_PAST) return list.map((p) => ({ ...p, others: [] }));
  const at = new Map<number, Mark>();
  for (const p of list) {
    const mark = at.get(p.node);
    if (mark) mark.others.push(p);
    else at.set(p.node, { ...p, others: [] });
  }
  return [...at.values()];
}
