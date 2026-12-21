import { create } from 'zustand';
import { bridge, type AgentKind, type CheckEnded, type RunEnded } from '../bridge';
import { AGENT_NAME } from '../agents/conversation';
import { participant } from '../agents/participants';
import { isSuperseded } from './diagnostics';
import type { Section } from '../guardian/center';

/**
 * In-app notifications built only from events the desktop shell reported:
 * agent runs that ended and verification checks that finished. Nothing is
 * inferred or invented. While Spectra is in the background a short summary is
 * also shown as an operating-system notification (see desktopText). They are kept
 * for this launch only.
 */
export interface Notice {
  id: number;
  at: number;
  repoId: string;
  tone: 'ok' | 'warning' | 'error' | 'info';
  title: string;
  detail?: string;
  /** Where "Show" goes. */
  target: { kind: 'session'; agent: AgentKind; slot: number } | { kind: 'problems' } | { kind: 'guardian'; section: Section };
  /** Notices with the same group within GROUP_MS are shown as one, with a count. */
  group?: string;
  count?: number;
}

/** How long repeats of one notice are grouped instead of listed again. */
export const GROUP_MS = 10 * 60 * 1000;
const RANK: Record<Notice['tone'], number> = { info: 0, ok: 0, warning: 1, error: 2 };

/**
 * Add a notice, folding it into a recent one of the same group. Returns the
 * new list and whether it deserves attention (a new notice, or a repeat that
 * raised the tone); a plain repeat only updates the count.
 */
export function addNotice(items: Notice[], n: Notice): { items: Notice[]; fresh: boolean } {
  const i = n.group ? items.findIndex((o) => o.group === n.group && n.at - o.at < GROUP_MS) : -1;
  if (i < 0) return { items: [n, ...items].slice(0, MAX_NOTICES), fresh: true };
  const old = items[i];
  const louder = RANK[n.tone] > RANK[old.tone];
  const merged: Notice = { ...(louder ? n : old), id: old.id, at: n.at, count: (old.count ?? 1) + 1 };
  return { items: [merged, ...items.filter((_, j) => j !== i)], fresh: louder };
}

export const MAX_NOTICES = 100;
let seq = 0;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function fromRun(e: RunEnded, at = Date.now()): Notice | null {
  if (!e.slot) return null;
  const who = `${AGENT_NAME[e.agent]} ${participant(e.agent, e.slot)}`;
  const [tone, verb]: [Notice['tone'], string] = e.stopped ? ['info', 'was stopped'] : e.ok ? ['ok', 'finished'] : ['error', 'failed'];
  return {
    id: ++seq,
    at,
    repoId: e.repoId,
    tone,
    title: `${who} ${verb}`,
    // The CLI's own exit report; review changes in Git before relying on them.
    detail: e.detail ?? (e.ok && !e.stopped ? 'Review its changes before relying on them.' : undefined),
    target: { kind: 'session', agent: e.agent, slot: e.slot },
  };
}

export function fromCheck(e: CheckEnded, at = Date.now()): Notice {
  const errors = e.diagnostics.filter((d) => d.severity === 'error').length;
  const warnings = e.diagnostics.filter((d) => d.severity === 'warning').length;
  const found = [errors && plural(errors, 'error'), warnings && plural(warnings, 'warning')].filter(Boolean).join(', ');
  let tone: Notice['tone'];
  let title: string;
  if (e.timedOut) [tone, title] = ['error', `Check timed out: ${e.command}`];
  else if (e.exitCode === null) [tone, title] = ['info', `Check stopped: ${e.command}`];
  else if (e.exitCode === 0 && !errors) [tone, title] = [warnings ? 'warning' : 'ok', `Check passed: ${e.command}`];
  else [tone, title] = ['error', `Check failed: ${e.command}`];
  const detail = [found, e.exitCode !== null ? `exit ${e.exitCode}` : '', `${(e.durationMs / 1000).toFixed(1)} s`]
    .filter(Boolean)
    .join(' · ');
  return { id: ++seq, at, repoId: e.repoId, tone, title, detail, target: { kind: 'problems' } };
}

const DESKTOP_KEY = 'spectra.desktopNotices';

/**
 * What an operating-system notification shows. The OS may keep it in its own
 * history, so check commands (which can hold tokens) and agent exit reports
 * stay in the app: only the outcome and, for checks, exit code and duration.
 */
export function desktopText(n: Notice): { title: string; body?: string } {
  if (n.target.kind === 'problems') return { title: n.title.split(':')[0], body: n.detail };
  // Guardian notices name only the agent label; affected resources stay in the app.
  return { title: n.title, body: 'Open Spectra to review it.' };
}

function loadDesktop(): boolean {
  try {
    return localStorage.getItem(DESKTOP_KEY) !== 'off';
  } catch {
    return true;
  }
}

interface NotificationsState {
  items: Notice[];
  /** Also show notices as operating-system notifications while Spectra is in the background. */
  desktop: boolean;
  setDesktop(on: boolean): void;
  /** Ids not yet seen in the open panel. */
  unread: number;
  open: boolean;
  push(n: Notice | null): void;
  setOpen(open: boolean): void;
  clear(): void;
}

export const useNotifications = create<NotificationsState>((set, get) => ({
  items: [],
  unread: 0,
  open: false,
  desktop: loadDesktop(),
  setDesktop(on) {
    try {
      localStorage.setItem(DESKTOP_KEY, on ? 'on' : 'off');
    } catch {
      /* storage unavailable: the choice lasts for this launch */
    }
    set({ desktop: on });
  },
  push(n) {
    if (!n) return;
    if (!n.id) n = { ...n, id: ++seq };
    const { items, fresh } = addNotice(get().items, n);
    // The desktop shell decides: only while its window is not focused, rate limited.
    if (fresh && get().desktop) {
      const d = desktopText(n);
      void bridge.notifyDesktop(d.title, d.body).catch(() => false);
    }
    const { open, unread } = get();
    set({ items, unread: open ? 0 : fresh ? Math.min(MAX_NOTICES, unread + 1) : unread });
  },
  setOpen: (open) => set(open ? { open, unread: 0 } : { open }),
  clear: () => set({ items: [], unread: 0 }),
}));

/** Collect notices from run and check events (desktop only). Call once. */
export function connectNotifications(): () => void {
  const { push } = useNotifications.getState();
  const offRuns = bridge.onAgentEvents(
    () => {},
    (e) => push(fromRun(e)),
  );
  // A result the Problems panel ignores (a newer run of the same check started) gets no notice either.
  const offChecks = bridge.onCheckEnded((e) => !isSuperseded(e) && push(fromCheck(e)));
  return () => {
    offRuns();
    offChecks();
  };
}
