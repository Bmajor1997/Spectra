import { describe, expect, it } from 'vitest';
import type { AgentConnection, AgentConnections } from '../bridge';
import { connection_facts, connection_steps } from './connections';

const conn = (over: Partial<AgentConnection> = {}): AgentConnection => ({
  agent: 'claude-code',
  found: true,
  location: '~/.local/bin/claude',
  version: null,
  versionSource: null,
  offlineReady: false,
  offlineReason: 'Installed at ~/.local/bin/claude. The offline profile starts only system binaries under /usr/bin.',
  ...over,
});
const all = (c: AgentConnection, over: Partial<AgentConnections> = {}): AgentConnections => ({
  agents: [c],
  offlineAvailable: true,
  os: 'linux',
  ...over,
});
const value = (rows: ReturnType<typeof connection_facts>, label: string) => rows.find((r) => r.label === label);

describe('agent connection facts', () => {
  it('never claims a sign-in state or a version it did not read', () => {
    const rows = connection_facts(conn(), true, 0);
    expect(value(rows, 'Sign-in')?.value).toMatch(/^Not checked/);
    expect(value(rows, 'Sign-in')?.tone).toBe('neutral');
    expect(value(rows, 'Version')?.value).toMatch(/^Not determined/);
    expect(value(rows, 'Version')?.tone).toBe('neutral');
  });

  it('names where a version came from', () => {
    const rows = connection_facts(conn({ version: '2.1.4', versionSource: 'npm package' }), true, 0);
    expect(value(rows, 'Version')).toMatchObject({ value: '2.1.4 (from the npm package)', tone: 'ok' });
  });

  it('shows monitoring-only when the offline profile cannot start the CLI', () => {
    const rows = connection_facts(conn(), true, 2);
    expect(value(rows, 'Execution profile')).toMatchObject({ tone: 'warning' });
    expect(value(rows, 'Execution profile')?.value).toMatch(/^Monitored only/);
    expect(value(rows, 'Isolation')?.value).toContain('/usr/bin');
    expect(value(rows, 'Active runs')?.value).toBe('2 running in this repository');
    const ready = connection_facts(conn({ offlineReady: true, offlineReason: 'Installed under /usr/bin' }), true, 0);
    expect(value(ready, 'Execution profile')?.tone).toBe('ok');
  });

  it('lists no capabilities for a missing CLI', () => {
    const rows = connection_facts(conn({ found: false, location: null }), true, 0);
    expect(rows.map((r) => r.label)).toEqual(['Installation', 'Runtime']);
    expect(value(rows, 'Runtime')?.value).toMatch(/^Unavailable/);
  });
});

describe('agent connection guidance', () => {
  it('walks through installing, PATH and sign-in for a missing CLI', () => {
    const c = conn({ agent: 'codex', found: false, location: null });
    const steps = connection_steps(c, all(c));
    expect(steps[0]).toContain('npm install -g @openai/codex');
    expect(steps.join(' ')).toContain('PATH');
    expect(steps.join(' ')).toContain('codex login');
  });

  it('explains the offline profile requirements', () => {
    const c = conn();
    expect(connection_steps(c, all(c)).join(' ')).toContain('/usr/bin');
    const noBwrap = connection_steps(c, all(c, { offlineAvailable: false }));
    expect(noBwrap.join(' ')).toContain('bubblewrap');
    expect(connection_steps(c, all(c, { offlineAvailable: false, os: 'windows' })).join(' ')).not.toContain('bubblewrap');
  });
});
