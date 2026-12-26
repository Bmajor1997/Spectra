import { finding_id } from '../guardian/incidents';
import { create } from 'zustand';
import { bridge, type AgentKind, type CheckEnded, type RunEnded, type RunEvent } from '../bridge';
import { AGENT_NAME } from '../agents/conversation';
import { participant } from '../agents/participants';
import { is_superseded } from './diagnostics';
import { before_close } from './closing';
import { LEVELS, type Section } from '../guardian/center';

/**
 * In-app notifications built only from events the desktop shell reported:
 * agent runs that ended, permissions an agent was refused, verification checks,
 * Guardian activity and launches refused at the ceiling. Nothing is inferred or
 * invented. While Spectra is in the background a short summary is also shown as
 * an operating-system notification (see desktop_text). On the desktop the list
 * is also kept on this device (see the native `notices` store), so notices from
 * earlier launches come back after a restart, marked as such.
 */
export const CATEGORIES = [
  'agent',
  'assignment',
  'assistance',
  'test',
  'build',
  'check',
  'resolution',
  'security',
  'incident',
  'quarantine',
  'runtime',
  'resource',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  agent: 'Agent runs',
  assignment: 'Assignment completion',
  assistance: 'Agent needs help',
  test: 'Test failures',
  build: 'Build failures',
  check: 'Other checks',
  resolution: 'Verified resolutions',
  security: 'Security warnings',
  incident: 'Guardian incidents',
  quarantine: 'Quarantine',
  runtime: 'Runtime',
  resource: 'Resources',
};

/** Critical security categories: always listed, whatever the preferences (§31). */
export const CRITICAL: ReadonlySet<Category> = new Set(['incident', 'quarantine']);

export interface Notice {
  id: number;
  at: number;
  repoId: string;
  tone: 'ok' | 'warning' | 'error' | 'info';
  category: Category;
  /** Seen by the developer (Show, Mark read), or something they did themselves. */
  read?: boolean;
  title: string;
  detail?: string;
  /** Where "Show" goes. */
  target:
    | { kind: 'session'; agent: AgentKind; slot: number }
    | { kind: 'problems' }
    | { kind: 'guardian'; section: Section; incident?: string }
    | { kind: 'mission' };
  /** Notices with the same group within GROUP_MS are shown as one, with a count. */
  group?: string;
  count?: number;
  /** Saved by an earlier launch of Spectra (never sent to the desktop again). */
  earlier?: boolean;
}

/** How long repeats of one notice are grouped instead of listed again. */
export const GROUP_MS = 10 * 60 * 1000;
const RANK: Record<Notice['tone'], number> = {
  info: 0,
  ok: 0,
  warning: 1,
  error: 2,
};

/**
 * Add a notice, folding it into a recent one of the same group. Returns the
 * new list and whether it deserves attention (a new notice, or a repeat that
 * raised the tone); a plain repeat only updates the count.
 */
export function add_notice(items: Notice[], n: Notice): { items: Notice[]; fresh: boolean } {
  // A notice from an earlier launch is history: a new one is never folded into it.
  const i = n.group ? items.findIndex((o) => !o.earlier && o.group === n.group && n.at - o.at < GROUP_MS) : -1;
  if (i < 0) return { items: [n, ...items].slice(0, MAX_NOTICES), fresh: true };
  const old = items[i];
  const louder = RANK[n.tone] > RANK[old.tone];
  // A plain repeat keeps whether it was read; a louder one asks for attention again.
  const merged: Notice = {
    ...(louder ? n : old),
    id: old.id,
    at: n.at,
    count: (old.count ?? 1) + 1,
    read: louder ? n.read : old.read,
  };
  return { items: [merged, ...items.filter((_, j) => j !== i)], fresh: louder };
}

export const MAX_NOTICES = 100;
let seq = 0;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function run_notice(e: RunEnded, at = Date.now()): Notice | null {
  if (!e.slot) return null;
  const who = `${AGENT_NAME[e.agent]} ${participant(e.agent, e.slot)}`;
  const [tone, verb]: [Notice['tone'], string] = e.stopped
    ? ['info', 'was stopped']
    : e.ok && e.refused
      ? ['warning', 'ended with some actions refused']
      : e.ok
      ? ['ok', 'finished']
      : ['error', 'failed'];
  return {
    id: ++seq,
    at,
    repoId: e.repoId,
    tone,
    category: 'agent',
    title: `${who} ${verb}`,
    // The CLI's own exit report; review changes in Git before relying on them.
    detail:
      e.detail ??
      (e.ok && e.refused && !e.stopped
        ? 'Its work may be missing. Open the session to see what was refused.'
        : e.ok && !e.stopped ? 'Review its changes before relying on them.' : undefined),
    target: { kind: 'session', agent: e.agent, slot: e.slot },
  };
}

const TEST = /\b(test|tests|pytest|unittest|jest|vitest|mocha|rspec|ctest|nextest|phpunit)\b/;
const BUILD = /\b(build|compile|tsc|make|cmake|gradle|mvn|msbuild|webpack|rollup|esbuild|check)\b/;

/** Whether a check command looks like tests or a build. Tests win: `make test` is a test run. */
export function check_kind(command: string): 'test' | 'build' | 'check' {
  const c = command.toLowerCase();
  return TEST.test(c) ? 'test' : BUILD.test(c) ? 'build' : 'check';
}

/**
 * A notice for a finished check. `failedBefore`: the previous finished run of
 * the same command in this repository failed, so a pass now is a resolution
 * that the check itself verified.
 */
export function check_notice(e: CheckEnded, at = Date.now(), failedBefore = false): Notice {
  const errors = e.diagnostics.filter((d) => d.severity === 'error').length;
  const warnings = e.diagnostics.filter((d) => d.severity === 'warning').length;
  const found = [errors && plural(errors, 'error'), warnings && plural(warnings, 'warning')].filter(Boolean).join(', ');
  let tone: Notice['tone'];
  let title: string;
  if (e.timedOut) [tone, title] = ['error', `Check timed out: ${e.command}`];
  else if (e.exitCode === null) [tone, title] = ['info', `Check stopped: ${e.command}`];
  else if (e.exitCode === 0 && !errors)
    [tone, title] = [
      warnings ? 'warning' : 'ok',
      `${failedBefore ? 'Check passes again' : 'Check passed'}: ${e.command}`,
    ];
  else [tone, title] = ['error', `Check failed: ${e.command}`];
  const detail = [found, e.exitCode !== null ? `exit ${e.exitCode}` : '', `${(e.durationMs / 1000).toFixed(1)} s`]
    .filter(Boolean)
    .join(' · ');
  const passed = e.exitCode === 0 && !errors && !e.timedOut;
  const category: Category = passed && failedBefore ? 'resolution' : check_kind(e.command);
  // What a security scan found is Guardian's to show: it stays open there until a later scan no longer reports it.
  const risks = e.diagnostics.filter((d) => d.security);
  // One that was stopped or timed out is not kept (native `findings::partial`): that is what its notice says.
  if (e.scanner && risks.length && !e.timedOut && e.exitCode !== null) {
    const counts = [...LEVELS]
      .reverse()
      .map((l) => [risks.filter((d) => (d.risk ?? 'moderate') === l).length, l] as const)
      .filter(([n]) => n);
    // Its card is the way in; the others are in the list below it.
    const worst = risks.find((d) => (d.risk ?? 'moderate') === counts[0]?.[1]);
    return {
      id: ++seq,
      at,
      repoId: e.repoId,
      tone: counts.some(([, l]) => l === 'critical' || l === 'high') ? 'error' : 'warning',
      category: 'security',
      title: `${e.scanner.tool} reports ${plural(risks.length, 'security risk')}`,
      detail: counts.map(([n, l]) => `${n} ${l}`).join(', '),
      target: { kind: 'guardian', section: 'Threats and Incidents', incident: worst && finding_id(worst) },
    };
  }
  return {
    id: ++seq,
    at,
    repoId: e.repoId,
    tone,
    category,
    title,
    detail,
    target: { kind: 'problems' },
  };
}

/** A check that ended in failure (for `failedBefore`). A stopped check says nothing either way. */
const check_failed = (e: CheckEnded) =>
  e.timedOut || (e.exitCode !== null && (e.exitCode !== 0 || e.diagnostics.some((d) => d.severity === 'error')));

/**
 * The agent reported that it asked for, or was refused, a permission, or sent a
 * notification (Claude Code hooks; print mode's `permission_denials`). Only the
 * tool's name is kept, never its input.
 */
export function agent_event_notice(e: RunEvent, at = Date.now()): Notice | null {
  if (!e.slot) return null;
  const k = e.event.kind;
  const who = `${AGENT_NAME[e.event.agent]} ${participant(e.event.agent, e.slot)}`;
  let title: string;
  if (k.type === 'permissionRequested') title = `${who} is asking to use ${k.tool}`;
  else if (k.type === 'permissionDenied') title = `${who} was not permitted to use ${k.tool}`;
  else if (k.type === 'notification') title = `${who} is waiting for you`;
  else return null;
  return {
    id: ++seq,
    at,
    repoId: e.repoId,
    tone: 'warning',
    category: 'assistance',
    title,
    detail:
      k.type === 'permissionDenied'
        ? 'Part of its work may be undone. Open the session to see what it needed.'
        : 'Open the session to answer it.',
    target: { kind: 'session', agent: e.event.agent, slot: e.slot },
    group: `assist:${e.repoId}:${e.event.agent}:${e.slot}:${k.type}`,
  };
}

/** A handoff the desktop shell refused because the concurrent run ceiling was reached. */
export function launch_refused_notice(repoId: string, who: string, message: string, at = Date.now()): Notice | null {
  if (!/^Launch ceiling reached/.test(message)) return null;
  return {
    id: ++seq,
    at,
    repoId,
    tone: 'warning',
    category: 'resource',
    title: `${who} could not start: launch ceiling reached`,
    detail: `${message.slice(0, 120)}. Wait for a run to end, or raise the ceiling in Guardian.`,
    target: { kind: 'guardian', section: 'Live Activity' },
    group: `ceiling:${repoId}`,
  };
}

const DESKTOP_KEY = 'spectra.desktopNotices';

/**
 * What an operating-system notification shows. The OS may keep it in its own
 * history, so check commands (which can hold tokens) and agent exit reports
 * stay in the app: only the outcome and, for checks, exit code and duration.
 */
export function desktop_text(n: Notice): { title: string; body?: string } {
  if (n.target.kind === 'problems') return { title: n.title.split(':')[0], body: n.detail };
  if (n.category === 'assistance')
    return {
      title: n.title.replace(/ (is asking|was not permitted) to use .*/, ' needs your attention'),
      body: 'Open Spectra to review it.',
    };
  // Guardian notices name only the agent label; affected resources stay in the app.
  return { title: n.title, body: 'Open Spectra to review it.' };
}

interface CategoryPref {
  /** Listed in the notification center (critical categories always are). */
  show: boolean;
  /** Also sent to the operating system, when desktop notifications are on. */
  desktop: boolean;
}
export type Prefs = Record<Category, CategoryPref>;
const PREFS_KEY = 'spectra.noticePrefs.v1';
/** Passing checks and runs are listed but not sent to the desktop by default. */
const QUIET_DESKTOP: ReadonlySet<Category> = new Set(['check', 'resolution', 'assignment']);
const defaults = (): Prefs =>
  Object.fromEntries(CATEGORIES.map((c) => [c, { show: true, desktop: !QUIET_DESKTOP.has(c) }])) as Prefs;

/** Validate stored preferences; unknown or malformed entries fall back to the defaults. */
export function parse_prefs(raw: string | null): Prefs {
  const out = defaults();
  try {
    const v = JSON.parse(raw ?? '{}') as Record<string, Partial<CategoryPref>>;
    for (const c of CATEGORIES) {
      const p = v?.[c];
      if (!p || typeof p !== 'object') continue;
      if (typeof p.show === 'boolean') out[c].show = p.show || CRITICAL.has(c);
      if (typeof p.desktop === 'boolean') out[c].desktop = p.desktop;
    }
  } catch {
    /* unreadable: defaults */
  }
  return out;
}

function load_prefs(): Prefs {
  try {
    return parse_prefs(localStorage.getItem(PREFS_KEY));
  } catch {
    return defaults();
  }
}

const unread_of = (items: readonly Notice[]) => items.filter((n) => !n.read).length;

function load_desktop(): boolean {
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
  set_desktop(on: boolean): void;
  prefs: Prefs;
  set_pref(category: Category, pref: Partial<CategoryPref>): void;
  /** Notices not yet read. */
  unread: number;
  open: boolean;
  push(n: Notice | null): void;
  set_open(open: boolean): void;
  mark_read(id?: number): void;
  clear(): void;
  /** Clear the list and, on the desktop, the saved copy (after a native confirmation). */
  clear_all(): Promise<void>;
  /** Why notices are not being saved, if they are not. */
  saveError: string | null;
  /** Notices from earlier launches were read (or there is nothing to read). */
  restored: boolean;
  /** Add the notices saved by earlier launches. */
  restore(saved: Notice[]): void;
}

export const useNotifications = create<NotificationsState>((set, get) => ({
  items: [],
  unread: 0,
  open: false,
  desktop: load_desktop(),
  prefs: load_prefs(),
  set_pref(category, pref) {
    const next = { ...get().prefs[category], ...pref };
    if (CRITICAL.has(category)) next.show = true;
    const prefs = { ...get().prefs, [category]: next };
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      /* storage unavailable: the choice lasts for this launch */
    }
    set({ prefs });
  },
  set_desktop(on) {
    try {
      localStorage.setItem(DESKTOP_KEY, on ? 'on' : 'off');
    } catch {
      /* storage unavailable: the choice lasts for this launch */
    }
    set({ desktop: on });
  },
  push(n) {
    if (!n) return;
    const pref = get().prefs[n.category];
    // Turned off by the developer: not listed and not sent (critical security always is).
    if (!pref.show && !CRITICAL.has(n.category)) return;
    if (!n.id) n = { ...n, id: ++seq };
    const { items, fresh } = add_notice(get().items, n);
    // The desktop shell decides: only while its window is not focused, rate limited.
    if (fresh && !n.read && get().desktop && pref.desktop) {
      const d = desktop_text(n);
      void bridge.notify_desktop(d.title, d.body).catch(() => false);
    }
    set({ items, unread: unread_of(items) });
  },
  set_open: (open) => set({ open }),
  mark_read(id) {
    const items = get().items.map((n) => (id === undefined || n.id === id ? { ...n, read: true } : n));
    set({ items, unread: unread_of(items) });
  },
  clear: () => set({ items: [], unread: 0 }),
  async clear_all() {
    // Rejects when the developer cancels the native confirmation: nothing is cleared then.
    if (bridge.canSaveNotices) await bridge.clear_notices();
    // The saved file is gone, so saving starts again, also after a read failure.
    set({ items: [], unread: 0, saveError: null, restored: true });
  },
  saveError: null,
  restored: false,
  restore(saved) {
    const earlier = saved.map((n) => ({ ...n, id: ++seq, earlier: true }));
    const items = [...get().items, ...earlier].sort((a, b) => b.at - a.at).slice(0, MAX_NOTICES);
    set({ items, unread: unread_of(items), restored: true });
  },
}));

/** What is written to disk: the notices themselves, without this launch's bookkeeping. */
export const to_saved = (items: readonly Notice[]): Notice[] =>
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  items.map(({ earlier, ...n }) =>
    // Only what a scan found has a name of its own. Conversations are counted from 1 in each launch, and a session's
    // name is that of its next hold too: another incident would be taken for this one.
    n.target.kind === 'guardian' && n.target.incident && !n.target.incident.startsWith('scan:')
      ? { ...n, target: { kind: 'guardian', section: n.target.section } }
      : n,
  );

const SAVE_DELAY_MS = 1000;

/**
 * Keep the list on this device (desktop only): read what earlier launches
 * saved, then save after each change. Nothing is saved before the saved list
 * was read, so a fresh launch never replaces it with an empty one, and nothing
 * is saved after a read failed (the native store refuses to overwrite a file it
 * cannot read; clearing deletes it).
 */
function keep_on_device(): () => void {
  if (!bridge.canSaveNotices) return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let inflight: Promise<unknown> = Promise.resolve();
  const save_now = () => {
    clearTimeout(timer);
    timer = undefined;
    const s = useNotifications.getState();
    if (!s.restored || s.saveError) return inflight;
    inflight = bridge.save_notices(to_saved(s.items)).catch((e: unknown) =>
      useNotifications.setState({
        saveError: e instanceof Error ? e.message : String(e),
      }),
    );
    return inflight;
  };
  bridge
    .load_notices()
    .then((saved) => {
      if (!stopped) useNotifications.getState().restore(saved);
    })
    .catch((e: unknown) => {
      if (!stopped)
        useNotifications.setState({
          saveError: e instanceof Error ? e.message : String(e),
          restored: false,
        });
    });
  const unsubscribe = useNotifications.subscribe((s, prev) => {
    if (s.items === prev.items || !s.restored || s.saveError) return;
    clearTimeout(timer);
    timer = setTimeout(() => void save_now(), SAVE_DELAY_MS);
  });
  // Closing the window does not unmount the page: a change still waiting for
  // the timer is written (and a write in flight finished) before it closes.
  const unclose = before_close(async () => {
    if (timer) await save_now();
    await inflight;
  });
  return () => {
    stopped = true;
    unsubscribe();
    unclose();
    // A change waiting to be written is written now, not lost.
    if (timer) void save_now();
  };
}

/** Collect notices from run and check events (desktop only). Call once. */
export function connect_notifications(): () => void {
  const { push } = useNotifications.getState();
  const off_saved = keep_on_device();
  const off_runs = bridge.on_agent_events(
    (e) => push(agent_event_notice(e)),
    (e) => push(run_notice(e)),
  );
  // Whether the last finished run of each command failed, per repository.
  const failed = new Map<string, boolean>();
  // A result the Problems panel ignores (a newer run of the same check started) gets no notice either.
  const off_checks = bridge.on_check_ended((e) => {
    if (is_superseded(e)) return;
    const key = `${e.repoId}\n${e.command}`;
    const before = failed.get(key) ?? false;
    // A stopped check proves nothing: keep the earlier outcome.
    if (e.timedOut || e.exitCode !== null) failed.set(key, check_failed(e));
    push(check_notice(e, Date.now(), before));
  });
  return () => {
    off_saved();
    off_runs();
    off_checks();
  };
}

export interface NoticeFilter {
  /** '' for every category. */
  category: Category | '';
  unreadOnly: boolean;
  /** Only this repository's notices (and those that name none); null for all. */
  repoId: string | null;
}
export const ANY: NoticeFilter = {
  category: '',
  unreadOnly: false,
  repoId: null,
};

export const filter_notices = (items: readonly Notice[], f: NoticeFilter) =>
  items.filter(
    (n) =>
      (!f.category || n.category === f.category) &&
      (!f.unreadOnly || !n.read) &&
      (f.repoId === null || !n.repoId || n.repoId === f.repoId),
  );

/** Notices by category, in CATEGORIES order, newest first within each. */
export function by_category(items: readonly Notice[]): [Category, Notice[]][] {
  return CATEGORIES.map((c) => [c, items.filter((n) => n.category === c)] as [Category, Notice[]]).filter(
    ([, list]) => list.length > 0,
  );
}

/** Unread critical security notices: shown in every layout, including Compact and Ambient. */
export const critical_unread = (items: readonly Notice[]) =>
  items.filter((n) => !n.read && (CRITICAL.has(n.category) || (n.category === 'security' && n.tone === 'error')))
    .length;
