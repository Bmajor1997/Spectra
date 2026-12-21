import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActivityField } from '../scene/activity';
import { Busy, Coalescer } from './watch';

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

  it('adds up paths reported without names across merged bursts', async () => {
    vi.useFakeTimers();
    const calls: Array<[string[], number]> = [];
    let release!: () => void;
    const c = new Coalescer((paths, more) => {
      calls.push([paths, more]);
      return calls.length === 1 ? new Promise<void>((r) => (release = r)) : Promise.resolve();
    }, 10);
    c.push(['a'], 5);
    c.push(['b'], 7);
    c.push(['c'], 1);
    release();
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toEqual([
      [['a'], 5],
      [['b', 'c'], 8],
    ]);
  });

  it('keeps the gap after a refresh even when nothing was waiting', async () => {
    vi.useFakeTimers();
    const calls: string[][] = [];
    const c = new Coalescer(async (paths) => void calls.push(paths), 100);
    c.push(['a']);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([['a']]);
    await vi.advanceTimersByTimeAsync(50);
    c.push(['b']); // the first refresh ended 50 ms ago
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(49);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual([['a'], ['b']]);
    await vi.advanceTimersByTimeAsync(200);
    c.push(['c']); // long enough after: runs at once
    expect(calls).toEqual([['a'], ['b'], ['c']]);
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

describe('watch coalescer while another load runs', () => {
  it('waits for a busy app instead of dropping the change, and a new burst resets retries', async () => {
    vi.useFakeTimers();
    let busy = 10;
    const done: string[][] = [];
    const c = new Coalescer(async (paths) => {
      if (busy-- > 0) throw new Busy('busy');
      done.push(paths);
    }, 10);
    c.push(['a']);
    await vi.advanceTimersByTimeAsync(500);
    expect(done).toEqual([['a']]);
    let fails = 0;
    const d = new Coalescer(() => {
      fails++;
      return Promise.reject(new Error('index error'));
    }, 10);
    d.push(['x']);
    await vi.advanceTimersByTimeAsync(500);
    d.push(['y']);
    await vi.advanceTimersByTimeAsync(500);
    expect(fails).toBe(8);
  });
});

describe('watcher attribution', () => {
  it('keeps an agent colour when the watcher reports the same change', () => {
    const a = new ActivityField();
    a.record(1, 'touch', 10, 'claude');
    a.record(1, 'touch', 11, 'system');
    expect(a.actor(1, 11)).toBe('claude');
    a.record(1, 'touch', 30, 'system');
    expect(a.actor(1, 30)).toBe('system');
  });
});
