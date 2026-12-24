import type { HistoryRecord } from '../bridge';

/**
 * Replay steps through what a conversation's console recorded: saved lines
 * from earlier launches, then this launch's lines. It only re-shows recorded
 * lines and the files they name. It never re-runs an agent, re-sends a prompt
 * or reconstructs file contents.
 */
export const SPEEDS = [1, 2, 4, 8] as const;
const MIN_MS = 150;
const MAX_MS = 1500;

/** Delay before showing step `i + 1`: the recorded gap, scaled and clamped so long pauses stay watchable. */
export function step_delay(records: readonly HistoryRecord[], i: number, speed: number) {
  const gap = (records[i + 1]?.at ?? 0) - (records[i]?.at ?? 0);
  return Math.round(Math.min(MAX_MS, Math.max(MIN_MS, gap)) / Math.max(1, speed));
}

/** Files named by the lines up to and including step `i`, most recent first, without repeats. */
export function named_files(records: readonly HistoryRecord[], i: number) {
  const out: string[] = [];
  for (let k = Math.min(i, records.length - 1); k >= 0; k--) {
    const p = records[k].path;
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

/** The step to stop at: the latest step at or before `i` whose line names a file, if any. */
export function last_file(records: readonly HistoryRecord[], i: number) {
  for (let k = Math.min(i, records.length - 1); k >= 0; k--) if (records[k].path) return k;
  return -1;
}
