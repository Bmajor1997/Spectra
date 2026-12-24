import { describe, expect, it } from 'vitest';
import { format_bytes, ceiling_label, usage_cells, format_duration, type ResourceReport, type RunUsage } from './resources';

const report: ResourceReport = {
  platform: 'linux',
  method: '',
  memoryCeilingMib: 0,
  capacity: 1,
  activeEverywhere: 1,
  runMinutes: 15,
  stdoutLimitBytes: 8 * 1024 * 1024,
  stderrLimitBytes: 2 * 1024 * 1024,
  running: [],
  recent: [],
};
const run = (over: Partial<RunUsage['meter']> = {}, ended: number | null = null): RunUsage => ({
  runId: 3,
  who: 'CL-01',
  agent: 'claude-code',
  startedMs: 0,
  endedMs: ended,
  outcome: ended === null ? null : 'completed',
  meter: {
    measured: true,
    samples: 4,
    cpuMs: 1500,
    memoryBytes: 300 * 1024 * 1024,
    peakMemoryBytes: 512 * 1024 * 1024,
    processes: 3,
    peakProcesses: 5,
    stdoutBytes: 2048,
    reported: null,
    ...over,
  },
});

describe('resource usage', () => {
  it('formats sizes and durations', () => {
    expect(format_bytes(512)).toBe('512 B');
    expect(format_bytes(1536)).toBe('1.5 KiB');
    expect(format_bytes(300 * 1024 * 1024)).toBe('300 MiB');
    expect(format_bytes(5 * 1024 ** 3)).toBe('5.0 GiB');
    expect(format_duration(42_000)).toBe('42 s');
    expect(format_duration(125_000)).toBe('2 min 05 s');
    expect(format_duration(3_900_000)).toBe('1 h 05 min');
    expect(ceiling_label(0)).toBe('Off');
    expect(ceiling_label(4096)).toBe('4 GiB per run');
  });

  it('shows current and peak values while a run is going', () => {
    expect(usage_cells(run(), report, 65_000)).toEqual([
      '1 min 05 s of 15 min',
      '2 s',
      '300 MiB (peak 512 MiB)',
      '3 (peak 5)',
      '2.0 KiB of 8.0 MiB',
      'not yet',
    ]);
  });

  it('keeps only peaks after it ended, and labels reported usage', () => {
    const r = run({ reported: { inputTokens: 10, cachedInputTokens: 90, outputTokens: 20, costUsd: 0.01234 } }, 30_000);
    const c = usage_cells(r, report, 99_999);
    expect(c[0]).toBe('30 s');
    expect(c[2]).toBe('peak 512 MiB');
    expect(c[5]).toBe('100 in · 20 out · $0.0123 estimate');
    expect(usage_cells(run({}, 1000), report, 0)[5]).toBe('none reported');
  });

  it('says what is not measured, and shows Windows memory as on Linux', () => {
    expect(usage_cells(run({ measured: false }), report, 0).slice(1, 4)).toEqual([
      'not measured',
      'not measured',
      'not measured',
    ]);
    expect(usage_cells(run({ samples: 0 }), report, 0)[1]).toBe('not measured');
    expect(usage_cells(run(), { ...report, platform: 'windows' }, 0)[2]).toBe(usage_cells(run(), report, 0)[2]);
  });
});
