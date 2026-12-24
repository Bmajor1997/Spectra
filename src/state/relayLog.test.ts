import { describe, expect, it, vi } from 'vitest';
import type { Assignment } from '../agents/relay';
import { changed_entries, run_in_order, to_entry } from './relayLog';

function assignment(id: string, status: Assignment['status'], repo = 'r0123456789abcdef'): Assignment {
  return {
    repo,
    root: '/w',
    branch: 'main',
    head: 'abc',
    id,
    at: 1,
    from: 'claude-code',
    slot: 1,
    target: 'codex',
    destination: 1,
    message: { id: 1, kind: 'message', speaker: 'claude-code', text: 'quoted response', runId: 3, at: 1 } as never,
    purpose: 'Independent review',
    reason: 'Check it',
    prompt: 'generated prompt',
    status,
  };
}

describe('Relay decision log', () => {
  it('never saves pending requests, the quoted response or the prompt', () => {
    expect(to_entry(assignment('a', 'pending'))).toBeNull();
    const entry = to_entry(assignment('b', 'denied'));
    expect(entry).toMatchObject({ id: 'b', status: 'denied', purpose: 'Independent review' });
    expect(JSON.stringify(entry)).not.toMatch(/quoted response|generated prompt/);
  });

  it('sends each change once, grouped by repository', () => {
    const sent = new Map<string, string>();
    const a = assignment('a', 'submitted');
    const records = [a, assignment('b', 'denied', 'r1111111111111111'), assignment('c', 'pending')];
    const first = changed_entries(records, sent);
    expect([...first.keys()].sort()).toEqual(['r0123456789abcdef', 'r1111111111111111']);
    expect(changed_entries(records, sent).size).toBe(0);
    a.status = 'started';
    const second = changed_entries(records, sent);
    expect(second.get('r0123456789abcdef')?.map((e) => e.status)).toEqual(['started']);
  });
});

describe('saving in order', () => {
  it('starts a later save for a repository only after the earlier one settles', async () => {
    const log: string[] = [];
    let finish_first: () => void = () => {};
    const first = run_in_order('r', () => {
      log.push('first started');
      return new Promise<void>((done) => (finish_first = done)).then(() => void log.push('first done'));
    });
    const second = run_in_order('r', async () => void log.push('second started'));
    const other = run_in_order('other', async () => void log.push('other repository'));
    await other;
    expect(log).toEqual(['first started', 'other repository']);
    finish_first();
    await Promise.all([first, second]);
    expect(log).toEqual(['first started', 'other repository', 'first done', 'second started']);
  });

  it('keeps going after a failed save', async () => {
    const failed = run_in_order('r', () => Promise.reject(new Error('disk full')));
    const next = run_in_order('r', async () => 'saved');
    await expect(failed).rejects.toThrow('disk full');
    await expect(next).resolves.toBe('saved');
  });
});

describe('unreadable saved Relay history', () => {
  it('stays deletable when the saved file cannot be read', async () => {
    const { bridge } = await import('../bridge');
    const { useRelayLog } = await import('./relayLog');
    Object.defineProperty(bridge, 'canSaveRelayLog', { value: true, configurable: true });
    const load = vi.spyOn(bridge, 'load_relay_log').mockRejectedValue(new Error('invalid JSON; delete the saved history'));
    const clear = vi.spyOn(bridge, 'clear_relay_log').mockResolvedValue();
    await useRelayLog.getState().load('r1');
    expect(useRelayLog.getState().unreadable).toBe(true);
    await useRelayLog.getState().clear();
    expect(clear).toHaveBeenCalledWith('r1');
    expect(useRelayLog.getState()).toMatchObject({ unreadable: false, error: null, saved: [] });
    load.mockRestore();
    clear.mockRestore();
  });
});

describe('Relay decisions saved during this launch', () => {
  it('can be deleted without reopening the repository', async () => {
    vi.useFakeTimers();
    const { bridge } = await import('../bridge');
    const { relay } = await import('../agents/relay');
    const { persist_relay, useRelayLog } = await import('./relayLog');
    Object.defineProperty(bridge, 'canSaveRelayLog', { value: true, configurable: true });
    const load = vi.spyOn(bridge, 'load_relay_log').mockResolvedValue([]);
    const record = vi.spyOn(bridge, 'record_relay_log').mockResolvedValue();
    const clear = vi.spyOn(bridge, 'clear_relay_log').mockResolvedValue();
    await useRelayLog.getState().load('r2222222222222222');
    expect(useRelayLog.getState()).toMatchObject({ saved: [], written: false });
    relay.records.unshift(assignment('w', 'denied', 'r2222222222222222'));
    persist_relay();
    await vi.advanceTimersByTimeAsync(300);
    expect(record).toHaveBeenCalled();
    expect(useRelayLog.getState().written).toBe(true);
    await useRelayLog.getState().clear();
    expect(useRelayLog.getState().written).toBe(false);
    relay.records.splice(0);
    [load, record, clear].forEach((m) => m.mockRestore());
    vi.useRealTimers();
  });
});

describe('deleting while another repository opens', () => {
  it('leaves the newly opened repository’s saved history alone', async () => {
    const { bridge } = await import('../bridge');
    const { useRelayLog } = await import('./relayLog');
    Object.defineProperty(bridge, 'canSaveRelayLog', { value: true, configurable: true });
    const entryB = { id: 'b' } as never;
    const load = vi.spyOn(bridge, 'load_relay_log').mockImplementation(async (repo) => (repo === 'rb' ? [entryB] : []));
    let finish: (fail?: unknown) => void = () => {};
    const clear = vi
      .spyOn(bridge, 'clear_relay_log')
      .mockImplementation(() => new Promise<void>((ok, no) => (finish = (fail) => (fail ? no(fail) : ok()))));
    await useRelayLog.getState().load('ra');
    const deleting = useRelayLog.getState().clear();
    await useRelayLog.getState().load('rb');
    finish();
    await deleting;
    expect(useRelayLog.getState()).toMatchObject({ repoId: 'rb', saved: [entryB], error: null });
    const failing = useRelayLog.getState().clear();
    await useRelayLog.getState().load('ra');
    finish(new Error('locked'));
    await failing;
    expect(useRelayLog.getState().error).toBeNull();
    [load, clear].forEach((m) => m.mockRestore());
  });
});
