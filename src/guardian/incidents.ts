import type { AgentKind } from '../bridge';
import type { Conversation } from '../agents/conversation';
import type { TalkInfo } from '../agents/talks';
import { sessionId } from '../agents/presence';
import { atLeast, type Activity } from './center';

/**
 * An open incident with everything Spectra knows about it, for its one card (ui/IncidentCard), the
 * banner and the map. It only joins what Guardian's report and feed, the agents' own transcripts and
 * the conversations already say; what is not known is null, and never "none".
 */
export interface Incident {
  /** Names it in links: the session's name, or `talk-<n>`. */
  id: string;
  /** A held agent, or a message that was not delivered. */
  kind: 'quarantine' | 'conversation';
  title: string;
  why: string[];
  session: { agent: AgentKind; slot: number } | null;
  /** Its runs that still go on: it is not contained before there is none. */
  running: number[];
  /** The run it is about; null when it is not known, or when what was refused never ran (then `changed` is empty). */
  run: number | null;
  /** Files that run reported changing; null when this launch has no transcript of it. */
  changed: string[] | null;
  /** Of these, files outside the repository, as the agent named them. */
  outside: string[];
  /** Whether the transcript still holds everything that run said. */
  complete: boolean;
  /** Guardian's own events about it, oldest first. */
  events: Activity[];
}

/** The parts of Guardian's report an incident comes from. */
interface Held {
  active: [number, { session: { provider: string; slot: number } }][];
  incidents: [{ provider: string; slot: number }, string][];
}

const EVENTS = 8;
const WRITE = /^(?:create|write|edit|delete) (.+)$/s;
const runOf = (a: Pick<Activity, 'resource'>) => Number(/\brun #?(\d+)/i.exec(a.resource)?.[1] ?? NaN);

/** The name Guardian's feed has for a session (`activity::actor`), for those that are no agent of their own too. */
const actorId = (provider: string, slot: number) =>
  sessionId(provider, slot) ??
  `${provider.endsWith('-cell') ? 'Task' : provider.endsWith('-api') ? 'Review' : 'Agent'}-${String(slot).padStart(2, '0')}`;

/**
 * What a run reported changing, in order, each file once, without the calls that failed or were refused. Null when the transcript does not hold the run;
 * not `complete` when lines were let go, which may have been its own.
 */
export function changedBy(c: Pick<Conversation, 'entries' | 'runs' | 'dropped'>, run: number) {
  if (!c.runs.has(run)) return null;
  const inside = new Set<string>();
  const outside = new Set<string>();
  for (const e of c.entries) {
    if (e.kind !== 'file' || e.runId !== run || e.ok === false) continue;
    const named = WRITE.exec(e.text)?.[1];
    if (named) (e.path ? inside : outside).add(e.path ?? named);
  }
  return { inside: [...inside], outside: [...outside], complete: !c.dropped };
}

/** Open incidents of a repository; those whose agent still runs first. */
export function incidentsOf(x: {
  repoId: string;
  report: Held | null;
  talks: readonly TalkInfo[];
  feed: readonly Activity[];
  conversations: ReadonlyMap<string, Conversation>;
}): Incident[] {
  const here = x.feed.filter((a) => a.repo === null || a.repo === x.repoId);
  const quarantines = (x.report?.incidents ?? []).map(([who, why]): Incident => {
    const id = sessionId(who.provider, who.slot) ?? `${who.provider} ${who.slot}`;
    const actor = actorId(who.provider, who.slot);
    const c = x.conversations.get(`${x.repoId}/${id}`);
    const running = (x.report?.active ?? []).flatMap(([run, { session: s }]) =>
      s.provider === who.provider && s.slot === who.slot ? [run] : [],
    );
    // Session names repeat in other repositories: an event that names a run of theirs is not about this one.
    const mine = (a: Activity) => {
      const run = runOf(a);
      return a.actor === actor && (a.repo !== null || Number.isNaN(run) || !c || c.runs.has(run) || running.includes(run));
    };
    const events = here.filter((a) => mine(a) && atLeast(a.severity, 'moderate'));
    // Since the last release. A refused prompt to an agent that is held already adds an event without a run.
    const released = here.filter((a) => a.event === 'release-hold').at(-1)?.seq ?? -1;
    const held = events.filter((a) => a.event === 'quarantine' && a.seq > released).map(runOf);
    // Never its last run for want of a better one: that one may have done nothing wrong.
    const run = held.filter((r) => r > 0).at(-1) || running.at(-1) || null;
    // The event names no run when Guardian refused a prompt or a handoff: nothing was started.
    const refused = run === null && held.length > 0;
    const files = refused ? { inside: [], outside: [], complete: true } : c && run !== null ? changedBy(c, run) : null;
    return {
      id,
      kind: 'quarantine',
      title: `${id} is quarantined`,
      why: [why],
      session:
        who.provider === 'codex' || who.provider === 'claude-code' ? { agent: who.provider, slot: who.slot } : null,
      running,
      run,
      changed: files?.inside ?? null,
      outside: files?.outside ?? [],
      complete: !!files?.complete,
      events: events.slice(-EVENTS),
    };
  });
  const talks = x.talks
    .filter((t) => t.state === 'held')
    .map(
      (t): Incident => ({
        id: `talk-${t.id}`,
        kind: 'conversation',
        title: `Conversation ${t.id} (${t.members.join(', ')}) is held`,
        why: t.held.map((f) => `${f.rule} (${f.severity}, matched “${f.evidence}”)`),
        session: null,
        running: [],
        run: null,
        changed: [],
        outside: [],
        complete: true,
        events: here.filter((a) => a.event === 'talk-held' && a.resource.startsWith(`talk ${t.id} `)),
      }),
    );
  return [...quarantines.sort((a, b) => b.running.length - a.running.length), ...talks];
}
