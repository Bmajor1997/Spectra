import { create } from 'zustand';
import type { CiReport } from '../bridge';
import { read_ci } from '../bridge/ci';

export function status_of(status: string, conclusion: string | null) {
  if (status === 'in_progress') return 'Running';
  if (status === 'pending') return 'Pending';
  if (['queued', 'waiting', 'requested'].includes(status)) return 'Queued';
  if (status !== 'completed') return 'Unknown';
  switch (conclusion) {
    case 'success': return 'Passed';
    case 'error': case 'failure': case 'timed_out': case 'startup_failure': return 'Failed';
    case 'skipped': return 'Skipped';
    case 'neutral': return 'Neutral';
    case 'cancelled': return 'Cancelled';
    case 'action_required': return 'Action required';
    case 'stale': return 'Stale';
    default: return 'Unknown';
  }
}

export function groups(report: CiReport, run?: number) {
  const rows = new Map<string, { title: string; run?: number; jobs: CiReport['entries']; status: string }>();
  for (const w of report.workflows) {
    if (w.head_sha !== report.sha || (run && run !== w.id)) continue;
    rows.set(String(w.check_suite_id), {
      title: w.name, run: w.run_number, jobs: [], status: status_of(w.status, w.conclusion),
    });
  }
  for (const job of report.entries) {
    const key = String(job.suite ?? job.provider);
    const row = rows.get(key) ?? { title: job.provider || 'Checks', jobs: [], status: '' };
    row.jobs.push(job);
    rows.set(key, row);
  }
  return [...rows.entries()];
}

export function counts(report: CiReport, run?: number) {
  const totals = new Map(['Passed', 'Running', 'Queued', 'Failed'].map((label) => [label, 0]));
  for (const [, row] of groups(report, run)) {
    const states = row.jobs.length ? row.jobs.map((j) => status_of(j.status, j.conclusion)) : [row.status];
    for (const label of states) totals.set(label, (totals.get(label) ?? 0) + 1);
  }
  return totals;
}

export function error_text(error: unknown) {
  return String((error as { message?: string })?.message ?? error);
}

export interface Scope {
  repoId: string;
  branch: string;
  head: string;
  pr?: number;
  run?: number;
}
interface Snapshot {
  report?: CiReport;
  at?: number;
  error?: string;
}

export const scope_key = ({ repoId, branch, head, pr, run }: Scope) => JSON.stringify([repoId, branch, head, pr, run]);
export const useCi = create<{ snapshots: Map<string, Snapshot> }>(() => ({ snapshots: new Map() }));

/** Only the latest request in the visible view may publish a result. */
export function ci_reader() {
  let generation = 0;
  return {
    cancel() { generation++; },
    async refresh(scope: Scope, polling: boolean, accept: (report: CiReport) => void, quiet = false) {
      const ticket = ++generation;
      const { repoId, branch, head, pr, run } = scope;
      const key = scope_key(scope);
      const previous = useCi.getState().snapshots.get(key);
      const publish = (value: Snapshot) => useCi.setState((s) => ({ snapshots: new Map(s.snapshots).set(key, value) }));
      try {
        const report = await read_ci(repoId, { pr, run, polling });
        if (ticket !== generation) return;
        if (report.branch !== branch || report.localSha !== head || (pr && report.pull?.number !== pr) ||
            (run && !report.workflows.some((w) => w.id === run && w.head_sha === report.sha))) {
          throw new Error('Checkout or run changed. Refresh the repository and try again.');
        }
        publish({ report, at: Date.now() });
        if (!run && report.sha === head) accept(report);
      } catch (error) {
        // A first read that nobody asked for may lack approval: the screen then offers Refresh instead.
        if (ticket === generation && !quiet) publish({ ...previous, error: error_text(error) });
      }
    },
  };
}
