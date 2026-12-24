import { afterEach, describe, expect, it, vi } from 'vitest';
import { Conversation } from '../agents/conversation';
import { bridge } from '../bridge';
import { before_close } from './closing';
import { connect_history, useHistory } from './history';

describe('closing the window', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('saves transcript lines still waiting for the timer, and runs every registered save', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    Object.defineProperty(bridge, 'canSaveHistory', { value: true, configurable: true });
    vi.spyOn(bridge, 'load_history').mockResolvedValue({});
    const write = vi.spyOn(bridge, 'save_history').mockResolvedValue();
    let closing: (() => Promise<unknown>) | null = null;
    vi.spyOn(bridge, 'on_closing').mockImplementation((save) => ((closing = save), () => {}));
    useHistory.setState({ enabled: true, off: [], saved: new Map(), written: new Map(), error: null });

    const other = vi.fn().mockResolvedValue(undefined);
    const remove_other = before_close(other);
    const c = new Conversation();
    const listeners = new Set<() => void>();
    const stop = connect_history(
      (l) => (listeners.add(l), () => listeners.delete(l)),
      () => new Map([['r0123456789abcdef/CX-01', c]]),
    );
    c.prompt(1, 'r0123456789abcdef', 'codex', 'final result', 1000);
    listeners.forEach((l) => l());
    expect(write).not.toHaveBeenCalled(); // the one-second timer has not fired
    expect(closing).not.toBeNull();
    await closing!();
    expect(write.mock.calls.at(-1)![2].map((r) => r.text)).toEqual(['final result']);
    expect(other).toHaveBeenCalledTimes(1);
    // A removed save no longer runs.
    remove_other();
    await closing!();
    expect(other).toHaveBeenCalledTimes(1);
    stop();
  });
});
