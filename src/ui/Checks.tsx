import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { CiEntry, CiReport } from '../bridge';
import { view_job } from '../bridge/ci';
import { ci_reader, counts, error_text, groups, scope_key, status_of, useCi, type Scope } from '../state/ci';
import { useDiagnostics } from '../state/diagnostics';
import { useShell, useViewsShown } from '../state/shell';
import { useSpectra } from '../state/store';
import { useViews } from '../state/views';
import { LocalChecks } from './ReviewParts';

const short = (sha: string) => sha.slice(0, 9);
const time = (date: string | number) => new Date(date).toLocaleTimeString();
const symbols: Record<string, [string, string]> = {
  Passed: ['✓', 'tone-ok'], Failed: ['×', 'tone-error'], Running: ['◉', 'tone-warning'], Queued: ['◷', 'tone-neutral'],
};

function Status({ label, count }: { label: string; count?: number }) {
  const [icon, tone] = symbols[label] ?? ['–', 'muted'];
  return <span className={tone}><span aria-hidden="true">{icon} </span>{label} {count}</span>;
}

export function open_checks(repoId: string, pr?: number) {
  useViews.setState({ step: 'checks', ciTarget: { repoId, pr, visit: (useViews.getState().ciTarget?.visit ?? 0) + 1 } });
  useViews.getState().open('review');
}

export function CiIndicator() {
  const repoId = useSpectra((s) => s.repoId);
  const repo = useSpectra((s) => s.model?.scene.repo);
  const snapshot = useCi((s) => s.snapshots.get(scope_key({ repoId: repoId ?? '', branch: repo?.branch ?? '', head: repo?.head ?? '' })));
  const local = useDiagnostics((s) => s.ci.get(repoId ?? ''));
  if (!repo?.isGit || !repoId) return null;
  const report = snapshot?.report ?? (local?.sha === repo.head && local?.branch === repo.branch ? local : undefined);
  const totals = report && counts(report);
  const label = totals && ['Failed', 'Running', 'Queued', 'Pending', ...totals.keys()].find((k) => k !== 'Passed' && totals.get(k));
  return (
    <button className="tb-chip" title="Checks & Workflows" onClick={() => open_checks(repoId)}>
      CI {report && <Status label={label || (report.incomplete ? 'Incomplete' : report.passed ? 'Passed' : 'No checks')} />}
      {!report && 'Unknown'}{snapshot?.error && report && ' · Stale'}
    </button>
  );
}

export function ReviewChecks({ repoId }: { repoId: string }) {
  const repo = useSpectra((s) => s.model?.scene.repo);
  const target = useViews((s) => s.ciTarget);
  const views = useViewsShown();
  const scope = { repoId, branch: repo?.branch ?? '', head: repo?.head ?? '', pr: target?.repoId === repoId ? target.pr : undefined };
  return <>
    {!views && <button className="btn" onClick={() => useViews.getState().set_step('changes')}>← Source Control</button>}
    <Tabs key={scope_key(scope) + (target?.visit ?? 0)} scope={scope} />
  </>;
}

function Tabs({ scope }: { scope: Scope }) {
  const [local, set_local] = useState(false);
  const [run, set_run] = useState<number>();
  const base = useCi((s) => s.snapshots.get(scope_key(scope))?.report);
  const active = { ...scope, run };
  return <section className="workflows">
    <nav className="wf-tabs" aria-label="Check provider">
      <button aria-pressed={!local} onClick={() => set_local(false)}>GitHub CI</button>
      <button aria-pressed={local} onClick={() => set_local(true)}>Local checks</button>
    </nav>
    {local ? <LocalChecks repoId={scope.repoId} /> :
      <GitHub key={scope_key(active)} scope={active} base={base} select_run={set_run} />}
  </section>;
}

function GitHub({ scope, base, select_run }: { scope: Scope; base?: CiReport; select_run: (id?: number) => void }) {
  const { repoId, run, pr, branch, head } = scope;
  const snapshot = useCi((s) => s.snapshots.get(scope_key(scope)));
  const { report, error, at } = snapshot ?? {};
  const [busy, set_busy] = useState(false);
  const reader = useMemo(ci_reader, []);
  const visible = useShell((s) => s.workspace === 'source-control');
  const refresh = useCallback(async (polling = false) => {
    set_busy(true);
    await reader.refresh({ repoId, run, pr, branch, head }, polling, (r) => useDiagnostics.getState().accept_ci(repoId, r));
    set_busy(false);
  }, [reader, repoId, run, pr, branch, head]);
  useLayoutEffect(() => {
    if (visible && run) void refresh();
    return reader.cancel;
  }, [visible, reader, refresh, run]);
  const totals = report && counts(report, run);
  const active = !!(totals?.get('Running') || totals?.get('Queued') || totals?.get('Pending') ||
    (report && groups(report, run).some(([, row]) => ['Running', 'Queued', 'Pending'].includes(row.status))));
  useEffect(() => {
    if (!visible || busy || error || !report?.canPoll || !active) return;
    const handle = setTimeout(() => void refresh(true), 30000);
    return () => clearTimeout(handle);
  }, [visible, busy, error, report, active, refresh]);
  const recent = report?.workflows ?? base?.workflows ?? [];
  const pull = report ? report.pull : base?.pull;
  return <>
    <div className="wf-bar">
      <strong>{branch || 'Detached HEAD'}</strong>
      {pull ? <span>PR #{pull.number} · {pull.branch} @ <code>{short(pull.sha)}</code></span> : pr && <span>PR #{pr}</span>}
      {pr && <button className="btn" onClick={() => open_checks(repoId)}>Current branch</button>}
      <span className="spacer" />
      <small className="muted">{at ? 'Updated ' + time(at) : 'Not refreshed'}</small>
      <button className="btn" disabled={busy || !head} onClick={() => void refresh()}>{busy ? 'Refreshing…' : 'Refresh'}</button>
    </div>
    <div className="wf-bar">
      <span>Local HEAD <code>{short(head) || 'No commits'}</code></span>
      {report && <strong>Checks at <code title={report.sha}>{short(report.sha)}</code></strong>}
      {!!recent.length && <label>Recent runs <select value={run ?? ''} onChange={(e) => select_run(Number(e.target.value) || undefined)}>
        <option value="">All checks on {pull ? 'PR head' : 'HEAD'}</option>
        {recent.map((w) => <option key={w.id} value={w.id}>{w.name} #{w.run_number} · {short(w.head_sha)}</option>)}
      </select></label>}
    </div>
    {error && <p role="alert" className="tone-warning">{report && 'Stale results · '}{error} Retry with Refresh.</p>}
    {!report && !busy && !error && <p className="review__card">Refresh to read GitHub CI with Guardian approval. Sign in with <code>gh auth login</code> outside Spectra.</p>}
    {report && totals && <>
      {report.sha !== head ? <p className="tone-warning">Checks belong to a different commit. Local source links and Problems updates are disabled.</p> :
        report.changedSince && <p className="tone-warning">Local edits may have moved reported lines.</p>}
      {(report.incomplete || report.skipped > 0) && <p className="tone-warning">Partial results. Some checks or failure evidence could not be loaded.</p>}
      <div className="wf-summary">{[...totals].map(([label, count]) => <Status key={label} label={label} count={count} />)}</div>
      <CheckResults key={report.sha} report={report} scope={scope} />
    </>}
  </>;
}

export function CheckResults({ report, scope }: { report: CiReport; scope: Scope }) {
  const [selected, select] = useState<number>();
  const rows = groups(report, scope.run);
  const job = report.entries.find((j) => j.id === selected) ??
    report.entries.find((j) => status_of(j.status, j.conclusion) === 'Failed') ?? report.entries.at(0);
  if (!rows.length) return <p>GitHub has no checks for this commit.</p>;
  return <div className="wf-grid">
    <section className="review__card">
      <h2>Workflow runs</h2>
      {rows.map(([key, row]) => <details open key={key}>
        <summary>{row.title} {row.status && <Status label={row.status} />}</summary>
        {row.jobs.map((j) => <button className="wf-job" key={j.id} aria-pressed={j.id === job?.id} onClick={() => select(j.id)}>
          <span>{j.name}</span><Status label={status_of(j.status, j.conclusion)} />
        </button>)}
        {!row.jobs.length && <p className="muted">No jobs reported yet.</p>}
      </details>)}
    </section>
    {job && <Job key={job.id} job={job} report={report} repoId={scope.repoId} />}
  </div>;
}

function Job({ job, report, repoId }: { job: CiEntry; report: CiReport; repoId: string }) {
  const [error, set_error] = useState('');
  const result = status_of(job.status, job.conclusion);
  const failure = report.jobs.find((j) => j.id === job.id);
  const d = report.sha === report.localSha ? failure?.location : null;
  const active = ['Running', 'Queued', 'Pending'].includes(result);
  return <section className="review__card wf-detail" aria-label="Job details">
    <div className="wf-bar"><h2>{job.name}</h2><Status label={result} /></div>
    {result === 'Failed' && <>
      <div className="wf-failure">
        <strong>{failure?.step || d?.message || failure?.tail.at(-1) || job.reason || job.conclusion.replaceAll('_', ' ')}</strong>
        {failure?.step && d && <p>{d.message}</p>}
        {d?.line ? <>
          <p><code>{d.path}:{d.line}</code></p>
          <button className="btn btn--primary" onClick={() => {
            const state = useSpectra.getState();
            if (state.repoId !== repoId || state.model?.scene.repo.head !== report.sha || !state.model.byPath.has(d.path)) {
              set_error('The source is no longer in this checkout. Refresh the repository.');
              return;
            }
            useDiagnostics.getState().show_at(d.path, d.line ?? 1, d.column ?? 1);
          }}>Open source</button>
        </> : <p>No verified location in this checkout.</p>}
      </div>
      <details>
        <summary>Job log</summary>
        {failure?.tail.length ? <pre>{failure.tail.join('\n')}</pre> :
          <p>{failure?.logUnavailable || (failure ? 'No log excerpt available.' : 'Log unavailable beyond the failed job limit.')}</p>}
      </details>
    </>}
    {active && <p>Reason · {job.reason || 'Unknown'}</p>}
    <p className="muted">{job.started ? 'Started ' + new Date(job.started).toLocaleString() : 'Start time unavailable'}
      {job.finished && ' · Finished ' + time(job.finished)}</p>
    {job.actions && job.url ? <button className="btn btn--ghost" onClick={() => void view_job(repoId, job.id).catch((e: unknown) => set_error(error_text(e)))}>View job on GitHub</button>
      : job.url ? <code>{job.url}</code> : <span className="muted">Job link unavailable</span>}
    {error && <p role="alert">{error} {job.url}</p>}
  </section>;
}
