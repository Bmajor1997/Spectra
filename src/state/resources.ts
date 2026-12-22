/**
 * Resource usage of agent runs (master brief §18, H2), from the native
 * `resource_usage` command (src-tauri/src/usage.rs). Measured values come from
 * the operating system; reported ones are what the CLI said about itself.
 */
import type { AgentKind } from '../bridge';

interface Reported {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** Claude Code's own cost estimate; Codex reports none. */
  costUsd: number | null;
}
interface Meter {
  measured: boolean;
  samples: number;
  cpuMs: number;
  memoryBytes: number;
  peakMemoryBytes: number;
  processes: number;
  peakProcesses: number;
  stdoutBytes: number;
  reported: Reported | null;
}
export interface RunUsage {
  runId: number;
  who: string;
  agent: AgentKind;
  startedMs: number;
  endedMs: number | null;
  outcome: 'completed' | 'failed' | 'stopped' | null;
  meter: Meter;
}
export interface ResourceReport {
  platform: 'linux' | 'windows' | 'other';
  method: string;
  memoryCeilingMib: number;
  capacity: number;
  activeEverywhere: number;
  runMinutes: number;
  stdoutLimitBytes: number;
  stderrLimitBytes: number;
  running: RunUsage[];
  recent: RunUsage[];
}

/** Choices for the per-run memory ceiling (spectra-core `usage::MEMORY_CEILINGS_MIB`). */
export const MEMORY_CEILINGS_MIB = [0, 1024, 2048, 4096, 8192] as const;

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export const ceilingLabel = (mib: number) => (mib === 0 ? 'Off' : `${mib / 1024} GiB per run`);

/** The cells of one run's row, in order: time, CPU, memory, processes, output, reported. */
export function cells(r: RunUsage, report: ResourceReport, now: number): string[] {
  const m = r.meter;
  const elapsed = (r.endedMs ?? now) - r.startedMs;
  const live = r.endedMs === null;
  const measured = m.measured && m.samples > 0;
  const memory = !measured
    ? 'not measured'
    : report.platform === 'windows'
      ? `${bytes(m.peakMemoryBytes)} peak committed`
      : live
        ? `${bytes(m.memoryBytes)} (peak ${bytes(m.peakMemoryBytes)})`
        : `peak ${bytes(m.peakMemoryBytes)}`;
  const tokens = m.reported
    ? `${m.reported.inputTokens + m.reported.cachedInputTokens} in · ${m.reported.outputTokens} out` +
      (m.reported.costUsd !== null ? ` · $${m.reported.costUsd.toFixed(4)} estimate` : '')
    : live
      ? 'not yet'
      : 'none reported';
  return [
    live ? `${duration(elapsed)} of ${report.runMinutes} min` : duration(elapsed),
    measured ? duration(m.cpuMs) : 'not measured',
    memory,
    measured ? (live ? `${m.processes} (peak ${m.peakProcesses})` : `peak ${m.peakProcesses}`) : 'not measured',
    `${bytes(m.stdoutBytes)} of ${bytes(report.stdoutLimitBytes)}`,
    tokens,
  ];
}
