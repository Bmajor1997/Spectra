import { finding_id } from '../guardian/incidents';
import { describe, expect, it, vi } from 'vitest';
import { bridge, type CheckEnded, type RunEnded } from '../bridge';
import {
  CATEGORIES,
  MAX_NOTICES,
  ANY,
  by_category,
  check_kind,
  connect_notifications,
  critical_unread,
  desktop_text,
  filter_notices,
  agent_event_notice,
  check_notice,
  launch_refused_notice,
  run_notice,
  parse_prefs,
  add_notice,
  to_saved,
  useNotifications,
  type Notice,
} from './notifications';
import type { RunEvent } from '../bridge';

const run = (over: Partial<RunEnded> = {}): RunEnded => ({
  runId: 1,
  repoId: 'r1',
  agent: 'codex',
  slot: 1,
  ok: true,
  detail: null,
  ...over,
});
const check = (over: Partial<CheckEnded> = {}): CheckEnded => ({
  runId: 1,
  repoId: 'r1',
  command: 'npm test',
  exitCode: 0,
  timedOut: false,
  durationMs: 1234,
  diagnostics: [],
  output: '',
  outputTruncated: false,
  ...over,
});
const diag = (severity: 'error' | 'warning') => ({
  path: 'a.ts',
  line: 1,
  column: 1,
  severity,
  message: 'm',
  code: null,
});

describe('notifications', () => {
  it('describes how an agent run ended', () => {
    expect(run_notice(run())).toMatchObject({ tone: 'ok', title: 'Codex CX-01 finished' });
    expect(run_notice(run({ ok: false, detail: 'exit 1' }))).toMatchObject({
      tone: 'error',
      title: 'Codex CX-01 failed',
      detail: 'exit 1',
    });
    expect(run_notice(run({ stopped: true, ok: false }))).toMatchObject({
      tone: 'info',
      title: 'Codex CX-01 was stopped',
    });
    expect(run_notice(run({ refused: true }))).toMatchObject({
      tone: 'warning',
      title: 'Codex CX-01 ended with some actions refused',
    });
    expect(run_notice(run({ slot: undefined }))).toBeNull();
  });

  it('describes check results from the real exit and diagnostics', () => {
    expect(check_notice(check())).toMatchObject({ tone: 'ok', title: 'Check passed: npm test', detail: 'exit 0 · 1.2 s' });
    expect(check_notice(check({ diagnostics: [diag('warning')] }))).toMatchObject({ tone: 'warning' });
    expect(check_notice(check({ exitCode: 1, diagnostics: [diag('error'), diag('error')] }))).toMatchObject({
      tone: 'error',
      detail: '2 errors · exit 1 · 1.2 s',
    });
    expect(check_notice(check({ exitCode: null, timedOut: true }))).toMatchObject({
      tone: 'error',
      title: 'Check timed out: npm test',
    });
    expect(check_notice(check({ exitCode: null }))).toMatchObject({ tone: 'info', title: 'Check stopped: npm test' });
  });

  it('keeps notices unread until read, and keeps a bounded list', () => {
    const s = useNotifications.getState();
    s.clear();
    s.push(run_notice(run()));
    s.push(run_notice(run()));
    expect(useNotifications.getState().unread).toBe(2);
    // Opening the panel does not mark anything read; reading does.
    s.set_open(true);
    expect(useNotifications.getState().unread).toBe(2);
    s.mark_read(useNotifications.getState().items[0].id);
    expect(useNotifications.getState().unread).toBe(1);
    s.mark_read();
    expect(useNotifications.getState().unread).toBe(0);
    s.set_open(false);
    for (let i = 0; i < MAX_NOTICES + 5; i++) s.push(run_notice(run()));
    expect(useNotifications.getState().items).toHaveLength(MAX_NOTICES);
  });
});

describe('desktop notifications', () => {
  it('asks the desktop shell only while enabled', () => {
    const spy = vi.spyOn(bridge, 'notify_desktop').mockResolvedValue(true);
    const store = useNotifications.getState();
    store.set_desktop(true);
    store.push(run_notice(run()));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toMatch(/finished$/);
    store.set_desktop(false);
    store.push(run_notice(run()));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(useNotifications.getState().items.length).toBeGreaterThanOrEqual(2);
    spy.mockRestore();
  });
});

describe('desktop_text', () => {
  it('keeps check commands and agent reports out of OS notifications', () => {
    const c = desktop_text(check_notice(check({ command: 'curl -H "Authorization: Bearer sk-secret" x', exitCode: 1 })));
    expect(c.title).toBe('Check failed');
    expect(JSON.stringify(c)).not.toContain('sk-secret');
    const r = desktop_text(run_notice(run({ ok: false, detail: 'token=abc leaked' }))!);
    expect(JSON.stringify(r)).not.toContain('token=abc');
  });
});

const event = (kind: RunEvent['event']['kind'], slot: number | undefined = 2): RunEvent => ({
  slot,
  runId: 3,
  repoId: 'r1',
  relPath: null,
  event: { agent: 'claude-code', sessionId: 's', provenance: 'verified', receivedAt: 0, kind },
});

describe('notification categories', () => {
  it('tells tests from builds by the command, tests first', () => {
    expect(check_kind('npm test')).toBe('test');
    expect(check_kind('python3 -m pytest -q')).toBe('test');
    expect(check_kind('make test')).toBe('test');
    expect(check_kind('cargo build --release')).toBe('build');
    expect(check_kind('npx tsc --noEmit')).toBe('build');
    expect(check_kind('ruff .')).toBe('check');
    expect(check_notice(check({ command: 'npm run build', exitCode: 2 })).category).toBe('build');
    expect(check_notice(check({ exitCode: 1 })).category).toBe('test');
  });

  it('calls a pass after a failure a verified resolution, and only then', () => {
    const again = check_notice(check(), 0, true);
    expect(again).toMatchObject({ category: 'resolution', tone: 'ok', title: 'Check passes again: npm test' });
    expect(check_notice(check(), 0, false).category).toBe('test');
    expect(check_notice(check({ exitCode: 1 }), 0, true).category).toBe('test');
    expect(check_notice(check({ exitCode: null, timedOut: true }), 0, true).category).toBe('test');
  });

  it('raises a help notice from permission reports, never with the tool input', () => {
    expect(agent_event_notice(event({ type: 'permissionDenied', tool: 'Bash' }))).toMatchObject({
      category: 'assistance',
      title: 'Claude Code CL-02 was not permitted to use Bash',
      target: { kind: 'session', agent: 'claude-code', slot: 2 },
    });
    expect(agent_event_notice(event({ type: 'permissionRequested', tool: 'Edit', summary: 'rm secrets' }))!.title).toBe(
      'Claude Code CL-02 is asking to use Edit',
    );
    expect(
      JSON.stringify(agent_event_notice(event({ type: 'permissionRequested', tool: 'Edit', summary: 'rm secrets' }))),
    ).not.toContain('secrets');
    expect(agent_event_notice(event({ type: 'agentMessage', text: 'hi' }))).toBeNull();
    expect(agent_event_notice({ ...event({ type: 'permissionDenied', tool: 'Bash' }), slot: undefined })).toBeNull();
    expect(desktop_text(agent_event_notice(event({ type: 'permissionDenied', tool: 'Bash' }))!).title).toBe(
      'Claude Code CL-02 needs your attention',
    );
  });

  it('reports a launch refused at the ceiling as resource exhaustion, not a busy session', () => {
    expect(launch_refused_notice('r1', 'CL-01', 'Launch ceiling reached: 2 of 2 agent runs are active')).toMatchObject({
      category: 'resource',
      title: 'CL-01 could not start: launch ceiling reached',
    });
    expect(launch_refused_notice('r1', 'CL-01', 'Session busy: this agent session is already running')).toBeNull();
  });
});

describe('notification preferences', () => {
  it('parse stored choices and never let critical security be hidden', () => {
    const p = parse_prefs(JSON.stringify({ agent: { show: false, desktop: false }, quarantine: { show: false }, x: 1 }));
    expect(p.agent).toEqual({ show: false, desktop: false });
    expect(p.quarantine.show).toBe(true);
    expect(p.incident.show).toBe(true);
    expect(Object.keys(parse_prefs('not json'))).toEqual([...CATEGORIES]);
    expect(parse_prefs(null).check.desktop).toBe(false);
  });

  it('drop hidden categories and keep desktop to the chosen ones', () => {
    const spy = vi.spyOn(bridge, 'notify_desktop').mockResolvedValue(true);
    const s = useNotifications.getState();
    s.clear();
    s.set_desktop(true);
    s.set_pref('agent', { show: false });
    s.push(run_notice(run()));
    expect(useNotifications.getState().items).toHaveLength(0);
    s.set_pref('agent', { show: true, desktop: false });
    s.push(run_notice(run()));
    expect(useNotifications.getState().items).toHaveLength(1);
    expect(spy).not.toHaveBeenCalled();
    s.set_pref('quarantine', { show: false });
    expect(useNotifications.getState().prefs.quarantine.show).toBe(true);
    // Something the developer did themselves arrives read and is never sent.
    s.push({ ...run_notice(run())!, read: true });
    expect(spy).not.toHaveBeenCalled();
    s.set_pref('agent', { show: true, desktop: true });
    spy.mockRestore();
  });
});

describe('filtering and grouping', () => {
  const n = (over: Partial<Notice>): Notice => ({
    id: 1,
    at: 0,
    repoId: 'r1',
    tone: 'info',
    category: 'agent',
    title: 't',
    target: { kind: 'problems' },
    ...over,
  });
  const items = [
    n({ id: 1, category: 'agent', read: true }),
    n({ id: 2, category: 'quarantine', tone: 'error', repoId: '' }),
    n({ id: 3, category: 'test', repoId: 'r2' }),
    n({ id: 4, category: 'security', tone: 'error', read: true }),
  ];

  it('filters by category, unread and repository', () => {
    expect(filter_notices(items, ANY)).toHaveLength(4);
    expect(filter_notices(items, { ...ANY, category: 'test' }).map((x) => x.id)).toEqual([3]);
    expect(filter_notices(items, { ...ANY, unreadOnly: true }).map((x) => x.id)).toEqual([2, 3]);
    // Notices that name no repository stay with every repository.
    expect(filter_notices(items, { ...ANY, repoId: 'r1' }).map((x) => x.id)).toEqual([1, 2, 4]);
  });

  it('groups in category order and counts unread critical security', () => {
    expect(by_category(items).map(([c]) => c)).toEqual(['agent', 'test', 'security', 'quarantine']);
    expect(critical_unread(items)).toBe(1);
    expect(critical_unread([...items, n({ id: 5, category: 'security', tone: 'error' })])).toBe(2);
    expect(critical_unread([n({ category: 'security', tone: 'warning' })])).toBe(0);
  });
});

describe('notification history on this device', () => {
  const saved = (over: Partial<Notice> = {}): Notice => ({
    id: 7,
    at: 1_000,
    repoId: 'r1',
    tone: 'error',
    category: 'quarantine',
    title: 'Codex CX-01 was quarantined',
    target: { kind: 'guardian', section: 'Quarantine and Recovery' },
    group: 'q:r1',
    ...over,
  });
  // The close hook is attached once, at the first save registered: keep it.
  let closing: () => Promise<unknown> = () => Promise.resolve();
  const desktop = (load: () => Promise<Notice[]>) => {
    vi.spyOn(bridge, 'on_closing').mockImplementation((cb) => ((closing = cb), () => {}));
    Object.defineProperty(bridge, 'canSaveNotices', { value: true, configurable: true });
    const save = vi.spyOn(bridge, 'save_notices').mockResolvedValue();
    vi.spyOn(bridge, 'load_notices').mockImplementation(load);
    return save;
  };
  const reset = () => {
    Object.defineProperty(bridge, 'canSaveNotices', { value: false, configurable: true });
    vi.restoreAllMocks();
    vi.useRealTimers();
    useNotifications.setState({ items: [], unread: 0, saveError: null, restored: false });
  };

  it('restores earlier notices and never saves before they were read', async () => {
    reset();
    vi.useFakeTimers();
    let release: (v: Notice[]) => void = () => {};
    const save = desktop(() => new Promise((r) => (release = r)));
    const off = connect_notifications();
    useNotifications.getState().push(run_notice(run({ ok: false }), 5_000));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(save).not.toHaveBeenCalled();
    release([saved()]);
    await vi.advanceTimersByTimeAsync(0);
    const items = useNotifications.getState().items;
    expect(items.map((n) => [n.title, !!n.earlier])).toEqual([
      ['Codex CX-01 failed', false],
      ['Codex CX-01 was quarantined', true],
    ]);
    expect(useNotifications.getState().unread).toBe(2);
    useNotifications.getState().mark_read();
    await vi.advanceTimersByTimeAsync(1_100);
    const written = save.mock.calls.at(-1)![0];
    expect(written).toHaveLength(2);
    expect(written.every((n) => n.read && !('earlier' in n))).toBe(true);
    off();
    reset();
  });

  it('stops saving when the saved list cannot be read', async () => {
    reset();
    vi.useFakeTimers();
    const save = desktop(() => Promise.reject(new Error('Saved notifications cannot be read.')));
    const off = connect_notifications();
    await vi.advanceTimersByTimeAsync(0);
    useNotifications.getState().push(run_notice(run(), 5_000));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(save).not.toHaveBeenCalled();
    expect(useNotifications.getState().saveError).toMatch(/cannot be read/);
    // Clear deletes the unreadable file; saving starts again.
    vi.spyOn(bridge, 'clear_notices').mockResolvedValue();
    await useNotifications.getState().clear_all();
    useNotifications.getState().push(run_notice(run(), 6_000));
    await vi.advanceTimersByTimeAsync(1_100);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toHaveLength(1);
    off();
    reset();
  });

  it('writes a change still waiting for the timer when the window closes', async () => {
    reset();
    vi.useFakeTimers();
    const save = desktop(() => Promise.resolve([]));
    const off = connect_notifications();
    await vi.advanceTimersByTimeAsync(0);
    useNotifications.getState().push(run_notice(run({ ok: false }), 5_000));
    expect(save).not.toHaveBeenCalled();
    await closing();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0][0].title).toBe('Codex CX-01 failed');
    // Nothing waiting: closing writes nothing more.
    await closing();
    expect(save).toHaveBeenCalledTimes(1);
    off();
    reset();
  });

  it('keeps a notice when its deletion is cancelled, and never folds a new notice into an earlier one', async () => {
    Object.defineProperty(bridge, 'canSaveNotices', { value: true, configurable: true });
    vi.spyOn(bridge, 'clear_notices').mockRejectedValue(new Error('Cancelled'));
    useNotifications.setState({ items: [saved({ earlier: true })], unread: 1 });
    await expect(useNotifications.getState().clear_all()).rejects.toThrow('Cancelled');
    expect(useNotifications.getState().items).toHaveLength(1);
    const { items } = add_notice([saved({ earlier: true })], saved({ id: 8, at: 2_000 }));
    expect(items).toHaveLength(2);
    expect(to_saved(items).some((n) => 'earlier' in n)).toBe(false);
    reset();
  });
});

describe('a security scan', () => {
  it('leads to Guardian, with how serious its findings are', () => {
    const d = (risk: 'low' | 'high') => ({
      path: 'a',
      line: 1,
      column: null,
      severity: 'warning' as const,
      message: 'x',
      code: null,
      security: true,
      risk,
    });
    const e = {
      runId: 1,
      repoId: 'r',
      command: 'scan .',
      exitCode: 0,
      timedOut: false,
      durationMs: 1,
      diagnostics: [d('low'), d('high')],
      output: '',
      outputTruncated: false,
      scanner: { tool: 'Semgrep', findings: 2, unplaced: 0 },
    };
    expect(check_notice(e)).toMatchObject({
      category: 'security',
      tone: 'error',
      title: 'Semgrep reports 2 security risks',
      detail: '1 high, 1 low',
      // The most serious one's card.
      target: { kind: 'guardian', section: 'Threats and Incidents', incident: finding_id(d('high')) },
    });
    // A risk level this version does not know is still reported, without a card to open.
    const unknown = { ...d('high'), risk: 'severe' } as unknown as ReturnType<typeof d>;
    expect(check_notice({ ...e, diagnostics: [unknown] })).toMatchObject({ title: 'Semgrep reports 1 security risk', target: { incident: undefined } });
    expect(check_notice({ ...e, diagnostics: [] }).category).toBe('check');
    // Stopped or timed out: nothing of it is kept, so it does not send anyone to Guardian.
    expect(check_notice({ ...e, exitCode: null }).title).toContain('Check stopped');
    expect(check_notice({ ...e, exitCode: null, timedOut: true })).toMatchObject({ category: 'check', target: { kind: 'problems' } });
  });
});

it('only a finding is remembered by its name: the next launch gives the others again', () => {
  const at = (incident: string): Notice => ({
    id: 1,
    at: 1,
    repoId: '',
    tone: 'warning',
    category: 'incident',
    title: 't',
    target: { kind: 'guardian', section: 'Threats and Incidents', incident },
  });
  const [talk, hold, scan] = to_saved([at('talk-1'), at('CL-01'), at('scan:a|b|c|0')]);
  expect(talk.target).toEqual({ kind: 'guardian', section: 'Threats and Incidents' });
  expect(hold.target).toEqual(talk.target);
  expect(scan.target).toMatchObject({ incident: 'scan:a|b|c|0' });
});
