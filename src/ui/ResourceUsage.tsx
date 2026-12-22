/**
 * Mission Control "Resource usage" (master brief §18, H2): what each agent run
 * in this worktree is using, against the limits Spectra enforces, and what it
 * does not measure or limit.
 */
import { useCallback, useEffect, useState } from 'react';
import { AGENT_NAME } from '../agents/conversation';
import { refreshGuardian, type GuardianReport } from '../state/guardian';
import {
  MEMORY_CEILINGS_MIB,
  bytes,
  ceilingLabel,
  cells,
  type ResourceReport,
  type RunUsage,
} from '../state/resources';

async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const api = await import('@tauri-apps/api/core');
  return api.invoke<T>(command, args);
}

const HEADINGS = ['Session', 'Time', 'CPU time', 'Memory', 'Processes', 'Output', 'Reported by the CLI'];

function Rows({ runs, report, now }: { runs: RunUsage[]; report: ResourceReport; now: number }) {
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
              {cells(r, report, now).map((c, i) => (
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
  const [report, setReport] = useState<ResourceReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [ceiling, setCeiling] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    invoke<ResourceReport>('resource_usage', { repoId: repo })
      .then((r) => {
        setReport(r);
        setError(null);
        setNow(Date.now());
      })
      .catch((e: unknown) => setError(String(e)));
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
    setBusy(true);
    try {
      // Guardian asks for approval in a native dialog; the epoch guards against a stale page.
      const g = await invoke<GuardianReport>('guardian_control', {
        repoId: repo,
        action: 'status',
        epoch: 0,
        capacity: 1,
      });
      await invoke('guardian_control', { repoId: repo, action: 'memory', capacity: chosen, epoch: g.epoch });
      setCeiling(null);
      refreshGuardian();
      load();
    } catch (e) {
      if (String(e) !== 'Cancelled') window.alert(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="usage">
      <p className="usage__limits">
        <strong>Enforced:</strong> {report.activeEverywhere} of {report.capacity} concurrent runs in use across
        worktrees · {report.runMinutes} min per run · {bytes(report.stdoutLimitBytes)} output ·{' '}
        {bytes(report.stderrLimitBytes)} diagnostics · memory ceiling {ceilingLabel(report.memoryCeilingMib)}. A run
        that goes over one of these is stopped and its session quarantined.
      </p>
      {report.running.length ? (
        <Rows runs={report.running} report={report} now={now} />
      ) : (
        <p className="muted">No agent run is going in this worktree.</p>
      )}
      {report.recent.length > 0 && (
        <details className="usage__recent">
          <summary>Recent runs ({report.recent.length})</summary>
          <Rows runs={report.recent} report={report} now={now} />
        </details>
      )}
      {report.platform !== 'other' && (
        <div className="usage__ceiling">
          <label>
            Memory ceiling{' '}
            <select value={chosen} disabled={busy} onChange={(e) => setCeiling(Number(e.target.value))}>
              {MEMORY_CEILINGS_MIB.map((m) => (
                <option key={m} value={m}>
                  {ceilingLabel(m)}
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
        {report.method} Memory over the ceiling between two measurements is not caught, and on Windows the ceiling
        compares the peak. CPU time and processes are measured but not limited; disk and network use are neither
        measured nor limited. Tokens and cost are what the CLI reported in its own output; Spectra does not check them,
        and the cost is the CLI&apos;s estimate, not a bill or a spending limit. Runs Spectra did not start are not
        shown.
      </p>
    </div>
  );
}
