import { afterEach, describe, expect, it, vi } from 'vitest';
import { Coalescer } from './watch';

afterEach(() => vi.useRealTimers());

describe('watch coalescer', () => {
  it('merges bursts that arrive during a refresh into one follow-up', async () => {
    vi.useFakeTimers();
    const calls: string[][] = [];
    let release!: () => void;
    const c = new Coalescer((paths) => {
      calls.push(paths.sort());
      return calls.length === 1 ? new Promise<void>((r) => (release = r)) : Promise.resolve();
    }, 100);
    c.push(['a']);
    c.push(['b']);
    c.push(['c', 'b']);
    expect(calls).toEqual([['a']]);
    release();
    await vi.advanceTimersByTimeAsync(99);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual([['a'], ['b', 'c']]);
  });

  it('retries a failed refresh at most three times', async () => {
    vi.useFakeTimers();
    let n = 0;
    const c = new Coalescer(() => {
      n++;
      return Promise.reject(new Error('busy'));
    }, 10);
    c.push(['a']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(n).toBe(4);
  });

  it('stops pending work', async () => {
    vi.useFakeTimers();
    let n = 0;
    let release!: () => void;
    const c = new Coalescer(() => {
      n++;
      return new Promise<void>((r) => (release = r));
    }, 10);
    c.push(['a']);
    c.push(['b']);
    c.stop();
    release();
    await vi.advanceTimersByTimeAsync(100);
    expect(n).toBe(1);
  });
});
