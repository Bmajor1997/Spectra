import { describe, expect, it, vi } from 'vitest';
import type { Assignment } from '../agents/relay';
import { changedEntries, toEntry } from './relayLog';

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
    expect(toEntry(assignment('a', 'pending'))).toBeNull();
    const entry = toEntry(assignment('b', 'denied'));
    expect(entry).toMatchObject({ id: 'b', status: 'denied', purpose: 'Independent review' });
    expect(JSON.stringify(entry)).not.toMatch(/quoted response|generated prompt/);
  });

  it('sends each change once, grouped by repository', () => {
    const sent = new Map<string, string>();
    const a = assignment('a', 'submitted');
    const records = [a, assignment('b', 'denied', 'r1111111111111111'), assignment('c', 'pending')];
    const first = changedEntries(records, sent);
    expect([...first.keys()].sort()).toEqual(['r0123456789abcdef', 'r1111111111111111']);
    expect(changedEntries(records, sent).size).toBe(0);
    a.status = 'started';
    const second = changedEntries(records, sent);
    expect(second.get('r0123456789abcdef')?.map((e) => e.status)).toEqual(['started']);
  });
});

describe('unreadable saved Relay history', () => {
  it('stays deletable when the saved file cannot be read', async () => {
    const { bridge } = await import('../bridge');
    const { useRelayLog } = await import('./relayLog');
    Object.defineProperty(bridge, 'canSaveRelayLog', { value: true, configurable: true });
    const load = vi.spyOn(bridge, 'loadRelayLog').mockRejectedValue(new Error('invalid JSON; delete the saved history'));
    const clear = vi.spyOn(bridge, 'clearRelayLog').mockResolvedValue();
    await useRelayLog.getState().load('r1');
    expect(useRelayLog.getState().unreadable).toBe(true);
    await useRelayLog.getState().clear();
    expect(clear).toHaveBeenCalledWith('r1');
    expect(useRelayLog.getState()).toMatchObject({ unreadable: false, error: null, saved: [] });
    load.mockRestore();
    clear.mockRestore();
  });
});
