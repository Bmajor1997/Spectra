/**
 * Mission Control "Resource usage" (master brief §18, H2): what each agent run
 * in this worktree is using, against the limits Spectra enforces, and what it
 * does not measure or limit.
 */
import { useCallback, useEffect, useState } from 'react';
import { AGENT_NAME } from '../agents/conversation';
import { refresh_guardian, type GuardianReport } from '../state/guardian';
import {
  MEMORY_CEILINGS_MIB,
  format_bytes,
  ceiling_label,
  usage_cells,
  type ResourceReport,
  type RunUsage,
} from '../state/resources';

async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const api = await import('@tauri-apps/api/core');
  return api.invoke<T>(command, args);
}

const HEADINGS = ['Session', 'Time', 'CPU time', 'Memory', 'Processes', 'Output', 'Reported by the CLI'];

function UsageRows({ runs, report, now }: { runs: RunUsage[]; report: ResourceReport; now: number }) {
  return (
    <div className="usage__table-wrap">
      <table className="sc-table usage-table">
        <thead>
          <tr>
            {HEADINGS.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.runId}>
              <td>
                <span className={`who who--${r.agent}`} title={AGENT_NAME[r.agent]}>
                  {r.who}
                </span>{' '}
                <span className="muted">
                  run {r.runId}
                  {r.outcome ? ` · ${r.outcome}` : ''}
                </span>
              </td>
              {usage_cells(r, report, now).map((c, i) => (
                <td key={i} className={c.startsWith('not ') || c === 'none reported' ? 'muted' : undefined}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ResourceUsage({ repo }: { repo: string }) {
  const [report, set_report] = useState<ResourceReport | null>(null);
  const [error, set_error] = useState<string | null>(null);
  const [now, set_now] = useState(() => Date.now());
  const [ceiling, set_ceiling] = useState<number | null>(null);
  const [busy, set_busy] = useState(false);
  const load = useCallback(() => {
    invoke<ResourceReport>('resource_usage', { repoId: repo })
      .then((r) => {
        set_report(r);
        set_error(null);
        set_now(Date.now());
      })
      .catch((e: unknown) => set_error(String(e)));
  }, [repo]);
  useEffect(() => {
    load();
    const t = window.setInterval(load, 2000);
    return () => window.clearInterval(t);
  }, [load]);

  if (error) return <p className="muted">Resource usage is unavailable: {error}</p>;
  if (!report) return <p className="muted">Reading resource usage…</p>;
  const chosen = ceiling ?? report.memoryCeilingMib;

  const review = async () => {
    set_busy(true);
    try {
      // Guardian asks for approval in a native dialog; the epoch guards against a stale page.
      const g = await invoke<GuardianReport>('guardian_control', {
        repoId: repo,
        action: 'status',
        epoch: 0,
        capacity: 1,
      });
      await invoke('guardian_control', { repoId: repo, action: 'memory', capacity: chosen, epoch: g.epoch });
      set_ceiling(null);
      refresh_guardian();
      load();
    } catch (e) {
      if (String(e) !== 'Cancelled') window.alert(String(e));
    } finally {
      set_busy(false);
    }
  };

  return (
    <div className="usage">
      <p className="usage__limits">
        <strong>Enforced:</strong> {report.activeEverywhere} of {report.capacity} concurrent runs in use across
        worktrees · {report.runMinutes} min per run · {format_bytes(report.stdoutLimitBytes)} output ·{' '}
        {format_bytes(report.stderrLimitBytes)} diagnostics · memory ceiling {ceiling_label(report.memoryCeilingMib)}. A run
        that goes over one of these is stopped and its session quarantined.
      </p>
      {report.running.length ? (
        <UsageRows runs={report.running} report={report} now={now} />
      ) : (
        <p className="muted">No agent run is going in this worktree.</p>
      )}
      {report.recent.length > 0 && (
        <details className="usage__recent">
          <summary>Recent runs ({report.recent.length})</summary>
          <UsageRows runs={report.recent} report={report} now={now} />
        </details>
      )}
      {report.platform !== 'other' && (
        <div className="usage__ceiling">
          <label>
            Memory ceiling{' '}
            <select value={chosen} disabled={busy} onChange={(e) => set_ceiling(Number(e.target.value))}>
              {MEMORY_CEILINGS_MIB.map((m) => (
                <option key={m} value={m}>
                  {ceiling_label(m)}
                </option>
              ))}
            </select>
          </label>
          <button className="btn" disabled={busy || chosen === report.memoryCeilingMib} onClick={() => void review()}>
            Review memory ceiling
          </button>
        </div>
      )}
      <p className="muted usage__notes">
        {report.method} Memory over the ceiling between two measurements is not caught. CPU time and processes are measured but not limited; disk and network use are neither
        measured nor limited. Tokens and cost are what the CLI reported in its own output; Spectra does not check them,
        and the cost is the CLI&apos;s estimate, not a bill or a spending limit. Runs Spectra did not start are not
        shown.
      </p>
    </div>
  );
}
