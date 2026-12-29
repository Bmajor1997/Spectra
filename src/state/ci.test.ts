import { beforeEach, expect, it, vi } from 'vitest';
import type { CiReport } from '../bridge';
import { invoke } from '@tauri-apps/api/core';
import { ci_reader, counts, groups, scope_key, status_of, useCi } from './ci';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const scope = { repoId: 'r', branch: 'topic', head: 'a'.repeat(40) };
const report: CiReport = {
  repo: 'owner/r', branch: scope.branch, localSha: scope.head, sha: scope.head,
  pull: null, pulls: [], changedSince: false, incomplete: false, canPoll: false,
  total: 0, passed: 0, pending: 0, other: 0, skipped: 0,
  workflows: [], entries: [], jobs: [], diagnostics: [],
};
const snapshot = () => useCi.getState().snapshots.get(scope_key(scope));

beforeEach(() => {
  useCi.setState({ snapshots: new Map() });
  vi.mocked(invoke).mockReset();
});

it('distinguishes queued and running checks and keeps same-name jobs in different workflows', () => {
  const entries = ['queued', 'in_progress', 'success', 'failure', 'skipped', 'cancelled', 'neutral', 'new'].map((state, id) => ({
    id, suite: id + 1, name: 'build', provider: 'github-actions', actions: true, url: '',
    status: id < 2 ? state : 'completed', conclusion: id < 2 ? '' : state, started: '', finished: '', reason: '',
  }));
  expect(groups({ ...report, entries })).toHaveLength(8);
  expect(Object.fromEntries(counts({ ...report, entries }))).toEqual({
    Passed: 1, Failed: 1, Queued: 1, Running: 1, Skipped: 1, Cancelled: 1, Neutral: 1, Unknown: 1,
  });
  expect(status_of('completed', 'timed_out')).toBe('Failed');
});

it('keeps a different PR head separate from local HEAD and accepts an empty branch result', async () => {
  const reader = ci_reader();
  const accepted: string[] = [];
  const accept = (r: CiReport) => accepted.push(r.sha);
  vi.mocked(invoke).mockResolvedValueOnce(report);
  await reader.refresh(scope, false, accept);
  expect(invoke).toHaveBeenCalledWith("ci_failures", { repoId: scope.repoId, query: { polling: false } });
  expect(snapshot()?.report?.entries).toEqual([]);
  const pull = { number: 4, branch: 'topic', sha: 'b'.repeat(40) };
  vi.mocked(invoke).mockResolvedValueOnce({ ...report, pull, sha: pull.sha });
  await reader.refresh(scope, false, accept);
  expect(snapshot()?.report?.sha).toBe(pull.sha);
  expect(snapshot()?.report?.localSha).toBe(scope.head);
  expect(accepted).toEqual([scope.head]);
});

it('retains the previous refresh and its timestamp on missing authentication or denied access', async () => {
  const reader = ci_reader();
  const accept = vi.fn();
  vi.mocked(invoke).mockResolvedValueOnce(report);
  await reader.refresh(scope, false, accept);
  const at = snapshot()?.at;
  expect(at).toBeDefined();
  for (const error of ['gh auth login', 'Guardian denied access']) {
    vi.mocked(invoke).mockRejectedValueOnce(new Error(error));
    await reader.refresh(scope, false, accept);
    expect(snapshot()).toEqual({ report, at, error });
  }
});

it('discards late responses after changing repository, branch or run', async () => {
  for (const change of [{ repoId: 'other' }, { branch: 'other' }, { run: 3 }]) {
    const reader = ci_reader();
    let finish: (value: CiReport) => void = () => { throw new Error('Missing request'); };
    const delayed = new Promise<CiReport>((resolve) => { finish = resolve; });
    vi.mocked(invoke).mockReturnValueOnce(delayed);
    const accept = vi.fn();
    const pending = reader.refresh(scope, false, accept);
    reader.cancel();
    vi.mocked(invoke).mockRejectedValueOnce(new Error('Not available'));
    await reader.refresh({ ...scope, ...change }, false, accept);
    finish(report);
    await pending;
    expect(snapshot()).toBeUndefined();
    expect(accept).not.toHaveBeenCalled();
  }
});

it('distinguishes a pending commit status from a queued Actions job', () => {
  expect(status_of('pending', null)).toBe('Pending');
  expect(status_of('queued', null)).toBe('Queued');
  expect(status_of('completed', 'error')).toBe('Failed');
});

it('says nothing when the first read, which nobody asked for, has no approval yet', async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error('Automatic refresh requires session approval. Refresh manually.'));
  await ci_reader().refresh(scope, true, vi.fn(), true);
  expect(snapshot()).toBeUndefined();
});
