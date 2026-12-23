import type { CheckRun, Problem } from './diagnostics';

/** What Spectra itself can say about merging. GitHub's own view is asked for separately and never guessed. */
export interface Fact {
  id: string;
  state: 'yes' | 'no' | 'unknown';
  text: string;
  step: 'changes' | 'checks';
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function readiness(i: {
  /** null: Git could not be read, so it is not known. */
  conflicts: number | null;
  changed: number | null;
  runs: Pick<CheckRun, 'result'>[];
  problems: Pick<Problem, 'severity'>[];
  /** Agent runs that may still be writing here. */
  running: number;
}): Fact[] {
  const errors = i.problems.filter((p) => p.severity === 'error').length;
  const last = i.runs[0];
  return [
    i.conflicts === null
      ? { id: 'conflicts', state: 'unknown', text: 'Git status could not be read', step: 'changes' }
      : i.conflicts
      ? { id: 'conflicts', state: 'no', text: `${plural(i.conflicts, 'file')} with merge conflicts`, step: 'changes' }
      : { id: 'conflicts', state: 'yes', text: 'No merge conflicts in this worktree', step: 'changes' },
    i.changed === null
      ? { id: 'changed', state: 'unknown', text: 'Uncommitted changes could not be read', step: 'changes' }
      : i.changed
      ? { id: 'changed', state: 'no', text: `${plural(i.changed, 'changed file')} not committed yet`, step: 'changes' }
      : { id: 'changed', state: 'yes', text: 'Everything is committed', step: 'changes' },
    !last
      ? { id: 'checks', state: 'unknown', text: 'No check has run in this session', step: 'checks' }
      : last.result === null
        ? { id: 'checks', state: 'unknown', text: 'A check is still running', step: 'checks' }
        : last.result.exitCode === 0
          ? { id: 'checks', state: 'yes', text: 'The latest check passed', step: 'checks' }
          : { id: 'checks', state: 'no', text: 'The latest check did not pass', step: 'checks' },
    errors
      ? { id: 'problems', state: 'no', text: `${plural(errors, 'error')} open in Problems`, step: 'checks' }
      : { id: 'problems', state: 'yes', text: 'No open errors in Problems', step: 'checks' },
    ...(i.running
      ? [
          {
            id: 'agents',
            state: 'no' as const,
            text: `${plural(i.running, 'agent run')} still working and may change files`,
            step: 'changes' as const,
          },
        ]
      : []),
  ];
}
