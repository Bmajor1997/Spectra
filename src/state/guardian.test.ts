import { describe, expect, it } from 'vitest';
import { QUIET, guardian_view, retains_answer, standing, useGuardian, type GuardianSignals, type GuardianSnapshot } from './guardian';

const base: GuardianSnapshot = { paused: false, monitored: false, active: [], incidents: [] };
it('offers Relay only while Guardian retains the answer in an available worktree', () => {
  const live = { ...base, completedRuns: [12] };
  expect(retains_answer(live, 12)).toBe(true);
  expect(retains_answer(live, 11)).toBe(false);
  expect(retains_answer(live, null)).toBe(false);
  expect(retains_answer(null, 12)).toBe(false);
  expect(retains_answer({ ...live, stopped: true }, 12)).toBe(false);
  expect(retains_answer({ ...live, paused: true }, 12)).toBe(false);
  expect(retains_answer({ ...live, completedRuns: [] }, 12)).toBe(false);
});

const cl1 = { provider: 'claude-code', slot: 1 };
const run = (id: number): GuardianSnapshot['active'][number] => [id, { session: cl1, parent: null }];

const held = (n = 1): GuardianSnapshot['incidents'] =>
  Array.from({ length: n }, (_, i) => [{ provider: 'codex', slot: i + 1 }, 'wrote during a read-only run']);
const NOW = 10_000_000;
const at = (event: string, ago: number, repo: string | null = 'r', over = {}) => ({
  event,
  atMs: NOW - ago,
  repo,
  actor: '',
  outcome: '',
  resource: '',
  ...over,
});
const signals = (over: Partial<GuardianSignals>): GuardianSignals => ({ ...QUIET, repo: 'r', now: NOW, ...over });
const level = (s: Partial<GuardianSnapshot> | null, x: Partial<GuardianSignals> = {}) =>
  guardian_view(s && { ...base, ...s }, signals(x)).level;

describe('Guardian on the map', () => {
  it('is calm only when its report was read and has nothing to say', () => {
    expect(guardian_view(base)).toMatchObject({ level: 'ready', text: 'no managed agents running' });
    expect(guardian_view({ ...base, active: [run(1), run(2)] })).toMatchObject({
      level: 'monitoring',
      text: 'supervising 2 agent runs',
    });
    expect(guardian_view({ ...base, monitored: true, active: [run(1)] }).text).toMatch(/unsandboxed, not contained/);
  });
  it('never looks protected without a report or a feed', () => {
    expect(level(null)).toBe('unavailable');
    expect(level({ active: [run(1)] }, { unreadable: true })).toBe('unavailable');
  });
  it('is contained only once no quarantined session runs', () => {
    expect(level({ incidents: [[cl1, 'x']], active: [run(1)] })).toBe('containing');
    expect(level({ incidents: held(), active: [run(1)] })).toBe('contained');
    expect(level({ incidents: held() }, { reviewing: true })).toBe('investigating');
  });
  it('says that a stop was not confirmed for as long as that very run goes on', () => {
    const feed = [at('signal-unconfirmed', 900_000, 'r', { resource: 'r/2' }), at('interrupt-exit', 9)];
    expect(level({ active: [run(1), run(2)] }, { feed })).toBe('failure');
    expect(level({ active: [run(2)], incidents: held(), paused: true }, { feed })).toBe('failure');
    expect(level({ active: [run(1)] }, { feed })).toBe('monitoring');
    expect(level({ active: [run(2)] }, { feed: [{ ...feed[0], repo: 'another' }] })).toBe('monitoring');
  });
  it('treats a journal that does not match as critical until it is accepted', () => {
    expect(level({ auditMismatch: true })).toBe('critical');
    expect(level({ auditMismatch: false }, { feed: [at('audit-anchor-mismatch', 9, null)] })).toBe('ready');
  });
  it('warns for a held conversation, and for a while after a refusal', () => {
    expect(level({ heldTalks: 1 })).toBe('warning');
    expect(level({}, { feed: [at('blocked', 60_000)] })).toBe('warning');
    expect(level({}, { feed: [at('blocked', 6 * 60_000)] })).toBe('ready');
  });
  it('shows approvals, stops and recovery', () => {
    const ask = (title: string) => ({ pending: [{ title, initiator: '' }] });
    expect(level(ask('Start agent'))).toBe('approval');
    expect(level({ ...ask('Release holds'), incidents: held() })).toBe('recovering');
    expect(level({ paused: true })).toBe('halted');
    // Not before the last run is gone.
    expect(level({ stopped: true, active: [run(1)] })).toBe('warning');
    expect(level({ paused: true, active: [run(1)] })).toBe('warning');
    expect(guardian_view({ ...base, stopped: true })).toMatchObject({
      level: 'halted',
      text: 'all agents stopped until you resume dispatch',
      section: 'Quarantine and Recovery',
    });
    expect(level({}, { feed: [at('release-hold', 5_000)] })).toBe('recovered');
    expect(level({}, { feed: [at('release-hold', 60_000)] })).toBe('ready');
    // A stop without a quarantine logs its release as a policy change.
    expect(level({}, { feed: [at('policy-changed', 5_000, 'r', { outcome: 'Holds released' })] })).toBe('recovered');
    expect(level({}, { feed: [at('policy-changed', 5_000, 'r', { outcome: 'Launch ceiling changed' })] })).toBe('ready');
  });
  it('leads to the incident', () => {
    expect(guardian_view({ ...base, incidents: held() }).section).toBe('Threats and Incidents');
  });
});

describe('what Guardian says about sessions', () => {
  it('names those it holds, with the reason, and whether anything can start', () => {
    const s = standing({ ...base, incidents: [[cl1, 'x']], paused: true });
    expect([...s.quarantined]).toEqual([['CL-01', 'x']]);
    expect(s).toMatchObject({ paused: true, stopped: false, unknown: false });
    expect(standing({ ...base, stopped: true }).stopped).toBe(true);
  });
  it('is unknown only after a failed read', () => {
    expect(standing(null).unknown).toBe(false);
    expect(standing(null, true).unknown).toBe(true);
  });
});

it('keeps the last report of a repository while a new one cannot be read, apart from what holds now', () => {
  const snap = {} as GuardianSnapshot;
  const { set } = useGuardian.getState();
  set('r', snap);
  set('r', null, true);
  expect(useGuardian.getState()).toMatchObject({ snapshot: null, failed: true });
  expect(useGuardian.getState().last).toBe(snap);
  set('other', null);
  expect(useGuardian.getState().last).toBeNull();
});
