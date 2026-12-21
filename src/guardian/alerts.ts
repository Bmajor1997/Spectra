/**
 * Which Guardian events become notifications. Only events that need the
 * developer and that they did not cause themselves: a stop you pressed is in
 * the activity feed, not a notice. Pending authorizations are not repeated
 * here; their own Guardian window is already the interruption.
 */
import { bridge } from '../bridge';
import { useNotifications, type Notice } from '../state/notifications';
import { useCenter, type Activity, type Section } from './center';

interface Rule {
  tone: 'error' | 'warning';
  section: Section;
  title: (who: string) => string;
  /** What happened and what to do next. */
  detail: string;
}

const RULES: Record<string, Rule> = {
  quarantine: {
    tone: 'error',
    section: 'Threats and Incidents',
    title: (who) => `Guardian quarantined ${who}`,
    detail: 'Its runs in this worktree were stopped. Review the reason before releasing the hold.',
  },
  'talk-held': {
    tone: 'warning',
    section: 'Threats and Incidents',
    title: (who) => `Guardian held a message from ${who}`,
    detail: 'It was not delivered and the conversation ended. Review the finding.',
  },
  blocked: {
    tone: 'warning',
    section: 'Live Activity',
    title: (who) => `Guardian refused a request from ${who}`,
    detail: 'Policy refused it, so nothing ran.',
  },
  'sharing-blocked': {
    tone: 'warning',
    section: 'Live Activity',
    title: () => 'Guardian refused to share an excerpt',
    detail: 'The excerpt looked sensitive or invalid; nothing was sent.',
  },
  'assignment-out-of-scope': {
    tone: 'warning',
    section: 'Live Activity',
    title: (who) => `${who} touched a file outside its assignment`,
    detail: 'Observed, not prevented: monitored agent CLIs are not contained. Review it on the Assignment Board.',
  },
  'read-only-write': {
    tone: 'error',
    section: 'Live Activity',
    title: (who) => `${who} reported a write during a read-only run`,
    detail: 'Spectra stopped the run. The write may already have happened: check the working tree.',
  },
  'signal-unconfirmed': {
    tone: 'warning',
    section: 'Quarantine and Recovery',
    title: () => 'A stopped run may still be running',
    detail: 'The stop signal could not be confirmed. Check the process before resuming.',
  },
};

/** Events that can raise a notice (for documentation and tests). */
export const ALERTING = Object.keys(RULES);

/** A notice for an activity entry, or null when it should only be recorded. */
export function fromActivity(a: Activity): Notice | null {
  const rule = RULES[a.event];
  if (!rule || a.actor === 'You') return null;
  const who = a.actor === 'Spectra' ? 'an agent' : a.actor;
  return {
    id: 0,
    at: a.atMs,
    repoId: a.repo ?? '',
    tone: rule.tone,
    title: rule.title(who),
    detail: rule.detail,
    target: { kind: 'guardian', section: rule.section },
    // Repeats of the same event by the same agent in the same repository are grouped.
    group: `${a.event}:${a.actor}:${a.repo ?? ''}`,
  };
}

/**
 * Read Guardian's activity feed for the whole launch (desktop only), so the
 * security center has it when opened and notices are raised while it is
 * closed. Call once.
 */
export function connectGuardianActivity(everyMs = 2000): () => void {
  if (bridge.kind !== 'tauri') return () => {};
  let live = true;
  let busy = false;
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
      for (const a of incoming) if (a.seq > last) push(fromActivity(a));
    } catch (e) {
      if (live) useCenter.setState({ error: e instanceof Error ? e.message : String(e) });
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
