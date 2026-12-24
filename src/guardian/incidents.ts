import type { AgentKind, Diagnostic, Scan, TimelineEntry } from '../bridge';
import type { Conversation } from '../agents/conversation';
import type { TalkInfo } from '../agents/talks';
import { session_id } from '../agents/presence';
import { LEVELS, at_least, type Activity, type Level } from './center';

/**
 * An open incident with everything Spectra knows about it, for its one card (ui/IncidentCard), the
 * banner and the map. It only joins what Guardian's report and feed, the agents' own transcripts and
 * the conversations already say, and what security scans reported; what is not known is null, and never "none".
 */
export interface Incident {
  /** Names it in links, and is the same in every launch: the session's name, `talk-<n>`, or what a scan found where. */
  id: string;
  /** A held agent, a message that was not delivered, or what a security scan reported. */
  kind: 'quarantine' | 'conversation' | 'finding';
  severity: Level;
  /** When it was first seen; null when that is not known. */
  since: number | null;
  /** Set when a security scan reported it: Guardian holds nothing for it. */
  finding?: {
    path: string;
    line: number | null;
    tool: string;
    rule: string | null;
    command: string;
    at: number;
    advice?: Diagnostic['advice'];
    noted?: string;
  };
  title: string;
  why: string[];
  session: { agent: AgentKind; slot: number } | null;
  /** Its runs that still go on: it is not contained before there is none. */
  running: number[];
  /** The run it is about; null when it is not known, or when what was refused never ran (then `changed` is empty). */
  run: number | null;
  /** The files it is in: for a scan its one file, else those that run reported changing; null when this launch has no transcript of it. */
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
const run_of = (a: Pick<Activity, 'resource'>) => Number(/\brun #?(\d+)/i.exec(a.resource)?.[1] ?? NaN);

/** The name Guardian's feed has for a session (`activity::actor`), for those that are no agent of their own too. */
const actor_id = (provider: string, slot: number) =>
  session_id(provider, slot) ??
  `${provider.endsWith('-cell') ? 'Task' : provider.endsWith('-api') ? 'Review' : 'Agent'}-${String(slot).padStart(2, '0')}`;

/**
 * What a run reported changing, in order, each file once, without the calls that failed or were refused. Null when the transcript does not hold the run;
 * not `complete` when lines were let go, which may have been its own.
 */
export function changed_by(c: Pick<Conversation, 'entries' | 'runs' | 'dropped'>, run: number) {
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

/** An agent held without an event of this launch to say more is held for the most serious reason. */
const level_of = (s: string | undefined): Level => LEVELS.find((l) => l === s) ?? 'critical';

/** The id of a finding's incident. `n`: how many before it in its scan say the same. */
export const finding_id = (f: Pick<Diagnostic, 'path' | 'code' | 'message'>, n = 0) =>
  `scan:${[f.path, f.code ?? '', f.message].join('|')}|${n}`;

/** The id of the incident that a Guardian event began; undefined when it began none that has a card. */
export function incident_of_event(a: Pick<Activity, 'event' | 'actor' | 'resource'>): string | undefined {
  if (a.event === 'quarantine') return /^(?:CL|CX)-\d+$/.test(a.actor) ? a.actor : undefined;
  if (a.event !== 'talk-held') return undefined;
  const talk = /^talk (\d+) /.exec(a.resource)?.[1];
  return talk && `talk-${talk}`;
}

/** A clock that is read twice for one event, natively and for its incident, may differ by this. */
const SLACK_MS = 5000;

/** Whether a link leads to this incident, and not to an earlier one of the same name. */
export const is_linked = (i: Incident, link: { incident: string | null; asOf: number | null }) =>
  i.id === link.incident && (link.asOf === null || i.since === null || i.since <= link.asOf + SLACK_MS);

/**
 * The open incidents that a line of the timeline may be the beginning of. More than one when a scan said the same
 * of several places in a file: the line does not say which it is.
 */
export function incidents_of_entry(
  e: Pick<TimelineEntry, 'event' | 'actor' | 'path' | 'summary' | 'atMs'>,
  open: readonly Incident[],
): Incident[] {
  // One that began later is another one, however alike.
  const then = (i: Incident) => i.since !== null && i.since <= e.atMs + SLACK_MS;
  if (e.event === 'quarantine')
    // Its last hold: an agent that was released and held again has a new one, with a later beginning.
    return open.filter((i) => i.kind === 'quarantine' && i.id === e.actor && then(i) && i.since! >= e.atMs - SLACK_MS);
  if (e.event !== 'risk-found' || !e.path) return [];
  // The timeline keeps the first 240 characters.
  const says = (text: string) =>
    e.summary.endsWith('…') ? text.startsWith(e.summary.slice(0, -1)) : text === e.summary;
  return open.filter((i) => {
    const f = i.finding;
    return !!f && f.path === e.path && says(f.noted ?? i.title) && then(i);
  });
}

/** What security scans reported and no later scan has shown to be gone. The same finding from two scans is one. */
export function findings_of(scans: readonly Scan[]): Incident[] {
  const out = new Map<string, Incident>();
  for (const s of scans) {
    const alike = new Map<string, number>();
    for (const f of s.findings) {
      const what = [f.path, f.code ?? '', f.message].join('|');
      const n = alike.get(what) ?? 0;
      alike.set(what, n + 1);
      const id = finding_id(f, n);
      const before = out.get(id);
      if (before) {
        before.since = Math.min(before.since ?? f.sinceMs, f.sinceMs);
        continue;
      }
      out.set(id, {
        id,
        kind: 'finding',
        severity: f.risk ?? 'moderate',
        since: f.sinceMs,
        title: f.message,
        why: [f.message],
        session: null,
        running: [],
        run: null,
        changed: [f.path],
        outside: [],
        complete: true,
        events: [],
        finding: {
          path: f.path,
          line: f.line,
          tool: s.tool,
          rule: f.code,
          command: s.command,
          at: s.atMs,
          advice: f.advice,
          noted: f.noted,
        },
      });
    }
  }
  return [...out.values()];
}

/** From the record, in Replay: it can be read, not acted on. */
export const is_past = (i: Incident) => i.id.startsWith('past:');

/** In a few words, for lists and labels. Nothing is called contained or resolved that is not. */
export const standing_of = (i: Incident) =>
  is_past(i)
    ? 'Open at this point in the record'
    : i.finding
      ? 'Unresolved'
      : i.running.length
        ? 'Not contained: the agent still runs'
        : i.kind === 'quarantine'
          ? 'Quarantined, waiting for your review'
          : 'Held: the message was not delivered';
export const advice_of = (i: Incident) =>
  is_past(i)
    ? 'Nothing here: this is the past. Return to Live to act.'
    : i.finding
      ? 'Fix it, then run the scan again: it closes when a whole report no longer has it.'
      : i.running.length
        ? 'Stop its run, then review what it changed.'
        : i.kind === 'quarantine'
          ? 'Review what it changed, then release it in Guardian.'
          : 'Review the message in Guardian.';

/** Open incidents of a repository; those whose agent still runs first. */
export function incidents_of(x: {
  repoId: string;
  report: Held | null;
  talks: readonly TalkInfo[];
  feed: readonly Activity[];
  conversations: ReadonlyMap<string, Conversation>;
}): Incident[] {
  const here = x.feed.filter((a) => a.repo === null || a.repo === x.repoId);
  const quarantines = (x.report?.incidents ?? []).map(([who, why]): Incident => {
    const id = session_id(who.provider, who.slot) ?? `${who.provider} ${who.slot}`;
    const actor = actor_id(who.provider, who.slot);
    const c = x.conversations.get(`${x.repoId}/${id}`);
    const running = (x.report?.active ?? []).flatMap(([run, { session: s }]) =>
      s.provider === who.provider && s.slot === who.slot ? [run] : [],
    );
    // Session names repeat in other repositories: an event that names a run of theirs is not about this one.
    const mine = (a: Activity) => {
      const run = run_of(a);
      return (
        a.actor === actor && (a.repo !== null || Number.isNaN(run) || !c || c.runs.has(run) || running.includes(run))
      );
    };
    const events = here.filter((a) => mine(a) && at_least(a.severity, 'moderate'));
    // Since the last release. A refused prompt to an agent that is held already adds an event without a run.
    const released = here.filter((a) => a.event === 'release-hold').at(-1)?.seq ?? -1;
    const holds = events.filter((a) => a.event === 'quarantine' && a.seq > released);
    const held = holds.map(run_of);
    // Never its last run for want of a better one: that one may have done nothing wrong.
    const run = held.filter((r) => r > 0).at(-1) || running.at(-1) || null;
    // The event names no run when Guardian refused a prompt or a handoff: nothing was started.
    const refused = run === null && held.length > 0;
    const files = refused ? { inside: [], outside: [], complete: true } : c && run !== null ? changed_by(c, run) : null;
    const began = holds.find((a) => run !== null && run_of(a) === run) ?? holds[0];
    return {
      id,
      kind: 'quarantine',
      severity: level_of(began?.severity),
      since: began?.atMs ?? null,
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
        severity: LEVELS[Math.max(0, ...t.held.map((f) => LEVELS.indexOf(f.severity)))],
        since:
          here.filter((a) => a.event === 'talk-held' && a.resource.startsWith(`talk ${t.id} `)).at(-1)?.atMs ?? null,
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
