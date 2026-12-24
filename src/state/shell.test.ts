import { describe, expect, it } from 'vitest';
import { PLANNED, WORKSPACES, hides_console, is_page, parse_shell } from './shell';
import { guardian_alerts, guardian_status, next_limit, type GuardianReport } from './guardian';

describe('shell navigation', () => {
  it('restores only known workspaces and falls back to Live Explorer', () => {
    expect(parse_shell(JSON.stringify({ workspace: 'guardian', collapsed: true }))).toEqual({ workspace: 'guardian', collapsed: true, views: true });
    expect(parse_shell(JSON.stringify({ workspace: 'teams', collapsed: 'yes' }))).toEqual({ workspace: 'explorer', collapsed: false, views: true });
    expect(parse_shell('not json')).toEqual({ workspace: 'explorer', collapsed: false, views: true });
    // Only an explicit choice keeps the classic layout.
    expect(parse_shell(JSON.stringify({ workspace: 'explorer', collapsed: false, views: false })).views).toBe(false);
    expect(parse_shell(null)).toEqual({ workspace: 'explorer', collapsed: false, views: true });
  });

  it('draws pages over Live Explorer; Communication and Replay reuse its stage', () => {
    expect(WORKSPACES.filter((w) => !is_page(w))).toEqual(['explorer', 'communication', 'replay']);
    // Planned workspaces are never presented as working ones.
    expect([...PLANNED].every((w) => is_page(w))).toBe(true);
  });
});

const report = (r: Partial<GuardianReport> = {}): GuardianReport => ({
  epoch: 1,
  paused: false,
  monitored: false,
  capacity: 1,
  relayUsed: 0,
  active: [],
  incidents: [],
  audit: [],
  ...r,
});

describe('Guardian status label', () => {
  it('never calls monitored (unsandboxed) launches protected', () => {
    const s = guardian_status(report({ monitored: true }), true, null, true);
    expect(s.label).toBe('Monitoring only');
    expect(s.tone).toBe('warning');
    expect(s.detail).toMatch(/unsandboxed/);
  });

  it('reports quarantine before anything else, then pause', () => {
    const incident: GuardianReport['incidents'][number] = [{ provider: 'codex', slot: 1 }, 'sensitive prompt'];
    expect(guardian_status(report({ monitored: true, paused: true, incidents: [incident] }), true).tone).toBe('error');
    expect(guardian_status(report({ paused: true }), true).label).toBe('Worktree paused');
  });

  it('says that all agents are stopped, over monitored mode and a paused worktree', () => {
    const s = guardian_status(report({ monitored: true, paused: true, stopped: true }), true);
    expect(s).toMatchObject({ label: 'All agents stopped', tone: 'error' });
  });

  it('lists every state that needs attention, and nothing in normal use', () => {
    const incident: GuardianReport['incidents'][number] = [{ provider: 'codex', slot: 1 }, 'x'];
    expect(guardian_alerts(report({ monitored: true }), true)).toEqual([]);
    expect(guardian_alerts(report({ stopped: true, incidents: [incident], paused: true }), true)).toHaveLength(2);
    expect(guardian_alerts(report({ paused: true }), true)[0].text).toMatch(/worktree is paused/);
    expect(guardian_alerts(report(), true, 'gone')[0]).toMatchObject({ tone: 'error' });
    expect(guardian_alerts(null, false)).toEqual([]);
  });

  it('leads to the incident that still runs, and offers to stop only that run', () => {
    const held = (provider: string, slot: number) => [{ provider, slot }, 'why'];
    const [alert] = guardian_alerts(
      report({
        incidents: [held('claude-code', 1), held('codex', 2)],
        active: [
          [4, { session: { provider: 'codex', slot: 2 } }],
          [5, { session: { provider: 'codex', slot: 1 } }],
        ],
      } as Partial<GuardianReport>),
      true,
    );
    expect(alert).toMatchObject({ incident: 'CX-02', running: [{ run: 4, id: 'CX-02' }] });
  });

  it('offers the next limit only for a launch refused at the ceiling', () => {
    expect(next_limit('Launch ceiling reached: 1 of 1 agent runs are active')).toBe(2);
    expect(next_limit('Launch ceiling reached: 3 of 3 agent runs are active')).toBe(6);
    expect(next_limit('Launch ceiling reached: 6 of 6 agent runs are active')).toBeNull();
    expect(next_limit('Cancelled')).toBeNull();
  });

  it('says when the state is unknown or unavailable instead of guessing', () => {
    expect(guardian_status(null, true).label).toBe('Checking');
    expect(guardian_status(report(), false).label).toBe('Unavailable');
    expect(guardian_status(report(), true, null, true)).toMatchObject({ label: 'Offline profile', tone: 'ok' });
    // Off Linux there is no OS boundary: managed launches are refused, never shown as protected.
    expect(guardian_status(report(), true, null, false)).toMatchObject({ label: 'Offline profile unavailable', tone: 'warning' });
  });

  it('shows a failed read as an error, never as the last known state', () => {
    const s = guardian_status(report(), true, 'Guardian unavailable');
    expect(s).toMatchObject({ label: 'Status unknown', tone: 'error' });
    expect(s.detail).toMatch(/Guardian unavailable/);
    expect(guardian_status(null, true, 'Guardian unavailable').label).toBe('Status unknown');
  });
});

describe('the new layout on screen', () => {
  it('is off in Ambient and Compact, which have no view bar to change a step or a tab', async () => {
    const { useShell, views_shown } = await import('./shell');
    const { useSpectra } = await import('./store');
    const layout = (operating: 'workspace' | 'focus' | 'ambient' | 'compact') =>
      useSpectra.setState({ prefs: { ...useSpectra.getState().prefs, operating } });
    const shown = (['workspace', 'focus', 'ambient', 'compact'] as const).map((o) => (layout(o), views_shown()));
    expect(shown).toEqual([true, true, false, false]);
    layout('workspace');
    useShell.setState({ views: false });
    expect(views_shown()).toBe(false);
    useShell.setState({ views: true });
  });
});

describe('agent console visibility', () => {
  it('counts the console as shown only when no page or minimal layout hides it', async () => {
    const { useAgents } = await import('./agents');
    const { useShell } = await import('./shell');
    const { useSpectra } = await import('./store');
    const layout = (operating: 'workspace' | 'ambient') => useSpectra.setState({ prefs: { ...useSpectra.getState().prefs, operating } });
    useAgents.setState({ consoleOpen: true });
    layout('workspace');
    // The default layout: conversations have one place.
    useShell.setState({ views: true });
    for (const workspace of WORKSPACES) {
      useShell.setState({ workspace });
      expect(useAgents.getState().shown()).toBe(workspace === 'communication');
    }
    // The classic layout.
    useShell.setState({ views: false });
    useShell.setState({ workspace: 'explorer' });
    expect(useAgents.getState().shown()).toBe(true);
    useShell.setState({ workspace: 'guardian' });
    expect(useAgents.getState().shown()).toBe(false);
    useShell.setState({ workspace: 'communication' });
    expect(useAgents.getState().shown()).toBe(true);
    // Replay shows the past: no composer there, so what arrives stays unread.
    useShell.setState({ workspace: 'replay' });
    expect(hides_console('replay') && !hides_console('explorer')).toBe(true);
    expect(useAgents.getState().shown()).toBe(false);
    useShell.setState({ workspace: 'communication' });
    layout('ambient');
    expect(useAgents.getState().shown()).toBe(false);
    useAgents.setState({ consoleOpen: false });
    layout('workspace');
    expect(useAgents.getState().shown()).toBe(false);
  });

  it('goes where the console is shown when a session is opened or an agent is asked', async () => {
    const { useAgents } = await import('./agents');
    const { useShell } = await import('./shell');
    const { useSpectra } = await import('./store');
    const layout = (operating: 'workspace' | 'ambient' | 'compact') =>
      useSpectra.setState({ prefs: { ...useSpectra.getState().prefs, operating } });
    const open = [
      () => useAgents.getState().open_session('codex', 2),
      () => useAgents.getState().ask('codex', 'a.ts'),
      () => useAgents.getState().ask_about('codex', 'Please fix this.'),
    ];
    for (const views of [true, false]) for (const go of open)
      for (const [operating, workspace] of [
        ['ambient', 'explorer'],
        ['compact', 'explorer'],
        ['workspace', 'replay'],
        ['workspace', 'guardian'],
      ] as const) {
        useAgents.setState({ consoleOpen: false, group: true });
        layout(operating);
        useShell.setState({ workspace, views });
        go();
        expect(useAgents.getState().shown()).toBe(true);
        // The group composer would hide the session or the draft.
        expect(useAgents.getState().group).toBe(false);
      }
    // Already visible, in the classic layout: the user stays where they are.
    layout('workspace');
    useShell.setState({ workspace: 'explorer', views: false });
    useAgents.getState().open_session('codex', 1);
    expect(useShell.getState().workspace).toBe('explorer');
  });
});
