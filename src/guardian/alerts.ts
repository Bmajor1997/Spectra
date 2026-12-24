/**
 * Which Guardian events become notifications. Only events that need the
 * developer and that they did not cause themselves: a stop you pressed is in
 * the activity feed, not a notice. Pending authorizations are not repeated
 * here; their own Guardian window is already the interruption.
 */
import { incident_of_event } from './incidents';
import { bridge } from '../bridge';
import { useNotifications, type Category, type Notice } from '../state/notifications';
import { useCenter, type Activity, type Section } from './center';

interface Rule {
  tone: 'error' | 'warning' | 'ok' | 'info';
  category: Category;
  section: Section;
  title: (who: string) => string;
  /** What happened and what to do next. */
  detail: string;
}

const RULES: Record<string, Rule> = {
  quarantine: {
    category: 'quarantine',
    tone: 'error',
    section: 'Threats and Incidents',
    title: (who) => `Guardian quarantined ${who}`,
    detail: 'Its runs in this worktree were stopped. Review the reason before releasing the hold.',
  },
  'talk-held': {
    category: 'incident',
    tone: 'warning',
    section: 'Threats and Incidents',
    title: (who) => `Guardian held a message from ${who}`,
    detail: 'It was not delivered and the conversation ended. Review the finding.',
  },
  blocked: {
    category: 'security',
    tone: 'warning',
    section: 'Live Activity',
    title: (who) => `Guardian refused a request from ${who}`,
    detail: 'Policy refused it, so nothing ran.',
  },
  // The one notice for it, however the launch was started. Its card in the console has the numbers.
  'launch-over-ceiling': {
    category: 'resource',
    tone: 'warning',
    section: 'Live Activity',
    title: (who) => `${who} could not start: launch ceiling reached`,
    detail: 'Nothing ran. Wait for a run to end, or raise the ceiling in Guardian.',
  },
  'sharing-blocked': {
    category: 'security',
    tone: 'warning',
    section: 'Live Activity',
    title: () => 'Guardian refused to share an excerpt',
    detail: 'The excerpt looked sensitive or invalid; nothing was sent.',
  },
  'assignment-out-of-scope': {
    category: 'security',
    tone: 'warning',
    section: 'Live Activity',
    title: (who) => `${who} touched a file outside its assignment`,
    detail: 'Observed, not prevented: monitored agent CLIs are not contained. Review it on the Assignment Board.',
  },
  'read-only-write': {
    category: 'incident',
    tone: 'error',
    section: 'Live Activity',
    title: (who) => `${who} reported a write during a read-only run`,
    detail: 'Spectra stopped the run. The write may already have happened: check the working tree.',
  },
  'signal-unconfirmed': {
    category: 'runtime',
    tone: 'warning',
    section: 'Quarantine and Recovery',
    title: () => 'A stopped run may still be running',
    detail: 'The stop signal could not be confirmed. Check the process before resuming.',
  },
};

/** Events that can raise a notice (for documentation and tests). */
export const ALERTING = [...Object.keys(RULES), 'assignment-state', 'assignment-verified'];

/** `assignment 3 in r0123456789abcdef: Complete` → 3, from the assignment commands' own subject. */
const ASSIGNMENT = /^assignment (\d+) in r[0-9a-f]{16}: (\w+)$/;

/**
 * Assignment completion and accepted verification. They are listed as history
 * even when you did them yourself, but then arrive read and are never sent to
 * the desktop: you already know.
 */
function assignment_notice(a: Activity): Notice | null {
  const m = ASSIGNMENT.exec(a.resource);
  if (!m) return null;
  const verified = a.event === 'assignment-verified';
  if (!verified && (a.event !== 'assignment-state' || m[2] !== 'Complete')) return null;
  const by = a.actor === 'You' ? 'you' : a.actor;
  return {
    id: 0,
    at: a.atMs,
    repoId: a.repo ?? '',
    tone: verified ? 'ok' : 'info',
    category: verified ? 'resolution' : 'assignment',
    read: a.actor === 'You',
    title: verified ? `Assignment ${m[1]} verified by ${by}` : `Assignment ${m[1]} marked complete by ${by}`,
    detail: verified
      ? 'Its verification was accepted on the Assignment Board.'
      : 'Completion is not verification. Review it, then verify it on the Assignment Board.',
    target: { kind: 'mission' },
  };
}

/** A notice for an activity entry, or null when it should only be recorded. */
export function activity_notice(a: Activity): Notice | null {
  if (a.event === 'assignment-state' || a.event === 'assignment-verified') return assignment_notice(a);
  const rule = RULES[a.event];
  if (!rule || a.actor === 'You') return null;
  const who = a.actor === 'Spectra' ? 'an agent' : a.actor;
  const incident = incident_of_event(a);
  return {
    id: 0,
    at: a.atMs,
    repoId: a.repo ?? '',
    tone: rule.tone,
    category: rule.category,
    title: rule.title(who),
    detail: rule.detail,
    target: { kind: 'guardian', section: rule.section, incident },
    // Repeats of the same event by the same agent in the same repository are grouped, but not two incidents.
    group: [a.event, a.actor, a.repo ?? '', ...(incident ? [incident] : [])].join(':'),
  };
}

/** Losing, then regaining, the desktop shell's Guardian activity feed. */
export function feed_notice(lost: boolean, at = Date.now()): Notice {
  return {
    id: 0,
    at,
    repoId: '',
    tone: lost ? 'error' : 'ok',
    category: 'runtime',
    title: lost ? "Spectra lost contact with Guardian's activity feed" : "Guardian's activity feed is back",
    detail: lost
      ? 'Security notices are delayed until it recovers. Guardian enforcement in the desktop shell does not depend on this feed.'
      : 'Notices raised while it was unreachable are now listed.',
    target: { kind: 'guardian', section: 'Live Activity' },
    group: 'guardian-feed',
  };
}

/**
 * Read Guardian's activity feed for the whole launch (desktop only), so the
 * security center has it when opened and notices are raised while it is
 * closed. Call once.
 */
export function connect_guardian_activity(everyMs = 2000): () => void {
  if (bridge.kind !== 'tauri') return () => {};
  let live = true;
  let busy = false;
  // Three failed reads in a row (about six seconds) count as lost contact; one recovery restores it.
  let failures = 0;
  let lost = false;
  const read = async () => {
    if (busy) return;
    busy = true;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const center = useCenter.getState();
      const last = center.feed.at(-1)?.seq ?? 0;
      const incoming = await invoke<Activity[]>('guardian_activity', { after: last });
      if (!live) return;
      center.add(incoming);
      const push = useNotifications.getState().push;
      for (const a of incoming) if (a.seq > last) push(activity_notice(a));
      failures = 0;
      if (lost) {
        lost = false;
        push(feed_notice(false));
      }
    } catch (e) {
      if (!live) return;
      useCenter.setState({ error: e instanceof Error ? e.message : String(e) });
      if (++failures === 3 && !lost) {
        lost = true;
        useNotifications.getState().push(feed_notice(true));
      }
    } finally {
      busy = false;
    }
  };
  void read();
  const timer = setInterval(() => void read(), everyMs);
  return () => {
    live = false;
    clearInterval(timer);
  };
}
