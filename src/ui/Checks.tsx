import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import type { CiEntry, CiReport } from '../bridge';
import { view_job } from '../bridge/ci';
import { ci_reader, counts, error_text, groups, scope_key, status_of, useCi, type Scope } from '../state/ci';
import { useDiagnostics } from '../state/diagnostics';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { useViews } from '../state/views';
import { LocalChecks } from './ReviewParts';

const short = (sha: string) => sha.slice(0, 9);
const time = (date: string | number) => new Date(date).toLocaleTimeString();
const TONE: Record<string, string> = { Passed: 'pass', Failed: 'fail', Running: 'run', Queued: 'wait', Pending: 'wait' };

/** 24 px line icons for this screen. Each stands beside words that say the same. */
const DRAWN: Record<string, ReactNode> = {
  Passed: <><circle cx="12" cy="12" r="9" /><path d="M8 12.3l2.8 2.8L16 9.6" /></>,
  Failed: <><circle cx="12" cy="12" r="9.5" fill="currentColor" stroke="none" /><path className="wf-icon__cut" d="M9 9l6 6M15 9l-6 6" /></>,
  Running: <circle cx="12" cy="12" r="9" strokeWidth="3" strokeDasharray="2.7 4.37" />,
  Queued: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2.5" /></>,
  other: <><circle cx="12" cy="12" r="9" /><path d="M8 12h8" /></>,
  refresh: <path d="M4.5 10a7.8 7.8 0 0 1 14-2.5M19.5 14a7.8 7.8 0 0 1-14 2.5M19 3.5v4.3h-4.3M5 20.5v-4.3h4.3" />,
  filter: <path d="M4 5h16l-6.3 7.5v5.2L10.3 20v-7.5z" />,
  file: <path d="M6 3h7.5L18 7.5V21H6zM13 3v5h5" />,
  out: <path d="M10.5 5H5v14h14v-5.5M13.5 4.5h6v6M19 5l-8.5 8.5" />,
  chevron: <path d="M9 5l7 7-7 7" />,
};

function Drawn({ id }: { id: string }) {
  return (
    <svg className={`wf-icon wf-icon--${id}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">{DRAWN[id] ?? DRAWN.other}</g>
    </svg>
  );
}

function Status({ label, children }: { label: string; children?: ReactNode }) {
  return <span className={`wf-status wf-status--${TONE[label] ?? 'other'}`}>
    <Drawn id={label === 'Pending' ? 'Queued' : label} /><span>{children ?? label}</span>
  </span>;
}

/** What most needs attention, as the title bar says it. Skipped and neutral jobs don't, once others passed. */
export function ci_headline(report: CiReport): [label: string, text: string] {
  const totals = counts(report);
  for (const label of ['Failed', 'Action required', 'Running', 'Queued', 'Pending', 'Cancelled', 'Stale', 'Unknown']) {
    const count = totals.get(label);
    if (count) return [label, `${count} ${label.toLowerCase()}`];
  }
  if (report.incomplete) return ['Unknown', 'Incomplete'];
  return totals.get('Passed') ? ['Passed', 'Passed'] : ['Unknown', 'No checks'];
}

/** How long ago, in words that stay true while the screen is open. */
export function checked_ago(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return 'just now';
  return minutes < 60 ? `${minutes} min ago` : `at ${time(at)}`;
}

function Checked({ at }: { at: number }) {
  const [now, set_now] = useState(() => Date.now());
  useEffect(() => {
    const handle = setInterval(() => set_now(Date.now()), 15000);
    return () => clearInterval(handle);
  }, []);
  return <span className="wf-checked" title={time(at)}>Checked {checked_ago(at, Math.max(at, now))}</span>;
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
  const [label, text] = report ? ci_headline(report) : ['Unknown', 'Not checked'];
  return (
    <button className={`tb-chip tb-ci tb-ci--${TONE[label] ?? 'other'}`} title="Checks & Workflows" onClick={() => open_checks(repoId)}>
      <Drawn id={label === 'Pending' ? 'Queued' : label} />CI · {text}{snapshot?.error && report && ' · Stale'}
    </button>
  );
}

/** Where this screen is, and the way back to the changes. */
export function ReviewCrumb() {
  return <nav className="wf-crumb" aria-label="Back to Review">
    <button onClick={() => useViews.getState().set_step('changes')}><Drawn id="chevron" />Review</button>
  </nav>;
}

export function ReviewChecks({ repoId }: { repoId: string }) {
  const repo = useSpectra((s) => s.model?.scene.repo);
  const target = useViews((s) => s.ciTarget);
  const scope = { repoId, branch: repo?.branch ?? '', head: repo?.head ?? '', pr: target?.repoId === repoId ? target.pr : undefined };
  return <Tabs key={scope_key(scope) + (target?.visit ?? 0)} scope={scope} />;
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
    // With Guardian's approval for this session the results are there at once. Without it nothing is asked unprompted.
    else if (visible && !useCi.getState().snapshots.has(scope_key({ repoId, run, pr, branch, head })))
      void reader.refresh({ repoId, run, pr, branch, head }, true, (r) => useDiagnostics.getState().accept_ci(repoId, r), true);
    return reader.cancel;
  }, [visible, reader, refresh, repoId, run, pr, branch, head]);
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
  const others = (report ?? base)?.pulls.filter((p) => p.number !== pr && p.branch !== branch) ?? [];
  const runs = <label className="wf-pick wf-pick--runs">
    <Drawn id="filter" />
    <select aria-label="Recent runs" value={run ?? ''} onChange={(e) => select_run(Number(e.target.value) || undefined)}>
      <option value="">Recent runs</option>
      {recent.map((w) => <option key={w.id} value={w.id}>{w.name} #{w.run_number} · {short(w.head_sha)}</option>)}
    </select>
    <Drawn id="chevron" />
  </label>;
  return <>
    <div className="wf-bar">
      <label className="wf-pick">
        <select aria-label="Checks shown" value={pr ?? ''} onChange={(e) => open_checks(repoId, Number(e.target.value) || undefined)}>
          <option value="">{branch ? 'Current branch' : 'Detached HEAD'}{!pr && pull ? ` · PR #${pull.number}` : ''}</option>
          {pr && <option value={pr}>PR #{pr}{pull ? ` · ${pull.branch}` : ''}</option>}
          {others.map((p) => <option key={p.number} value={p.number}>PR #{p.number} · {p.branch}</option>)}
        </select>
        <Drawn id="chevron" />
      </label>
      <span className="spacer" />
      {at ? <Checked key={at} at={at} /> : <span className="wf-checked">Not checked yet</span>}
      <button className="wf-refresh" disabled={busy || !head} aria-busy={busy} onClick={() => void refresh()}>
        <Drawn id="refresh" />{busy ? 'Refreshing…' : 'Refresh'}
      </button>
    </div>
    {error && <p role="alert" className="wf-note">{report && 'Stale results · '}{error} Retry with Refresh.</p>}
    {/* With no results to stand above, the list is here: it is the way back from a run that did not load. */}
    {!report && run && <div className="wf-bar">{runs}</div>}
    {!report && !error && <section className="wf-card wf-empty">
      <h2>{busy ? 'Reading GitHub…' : 'See this branch’s GitHub checks'}</h2>
      <p>{head ? <>Choose Refresh. Guardian asks before Spectra reads GitHub. Spectra uses the GitHub CLI: if it isn’t signed in yet, run <code>gh auth login</code> in a terminal first.</>
        : 'This repository has no commits yet, so GitHub has nothing to check.'}</p>
    </section>}
    {report && totals && <>
      {report.sha !== head ? <p className="wf-note">These checks belong to a different commit than the one open here, so source links are off.</p> :
        report.changedSince && <p className="wf-note">Local edits may have moved reported lines.</p>}
      {(report.incomplete || report.skipped > 0) && <p className="wf-note">Partial results. Some checks or failure evidence could not be loaded.</p>}
      <div className="wf-summary" role="group" aria-label="Check totals">
        {[...totals].map(([label, count]) => <Status key={label} label={label}>{count} {label.toLowerCase()}</Status>)}
      </div>
      <CheckResults key={report.sha} report={report} scope={scope} filter={runs} />
      <p className="wf-commits">Checks at <code title={report.sha}>{short(report.sha)}</code> · Local HEAD <code title={head}>{short(head) || 'No commits'}</code></p>
    </>}
  </>;
}

export function CheckResults({ report, scope, filter }: { report: CiReport; scope: Scope; filter?: ReactNode }) {
  const [selected, select] = useState<number>();
  // What failed comes first: a commit can have more workflows than fit on the screen.
  const failing = (jobs: CiEntry[]) => jobs.some((j) => status_of(j.status, j.conclusion) === 'Failed');
  const rows = groups(report, scope.run).sort(([, a], [, b]) => Number(failing(b.jobs)) - Number(failing(a.jobs)));
  const listed = rows.flatMap(([, row]) => row.jobs);
  // A failure with a known line says more than a job that only sums up the others.
  const placed = (j: CiEntry) => report.sha === report.localSha && report.jobs.some((f) => f.id === j.id && f.location?.line);
  const job = listed.find((j) => j.id === selected) ?? listed.find((j) => failing([j]) && placed(j)) ?? listed.find((j) => failing([j])) ?? listed.at(0);
  return <div className="wf-grid">
    <section className="wf-card">
      <div className="wf-head"><h2>Workflows</h2>{filter}</div>
      {!rows.length && <p className="wf-quiet">GitHub has no checks for this commit.</p>}
      {rows.map(([key, row]) => <details open className="wf-group" key={key}>
        <summary><Drawn id="chevron" /><span className="wf-group__name">{row.title}</span>
          {row.run && rows.filter(([, r]) => r.title === row.title).length > 1 && <span className="wf-quiet">#{row.run}</span>}
          {!row.jobs.length && row.status && <Status label={row.status} />}</summary>
        {row.jobs.map((j) => {
          const label = status_of(j.status, j.conclusion);
          return <button className={`wf-job wf-job--${TONE[label] ?? 'other'}`} key={j.id} aria-pressed={j.id === job?.id} onClick={() => select(j.id)}>
            <Status label={label}>{j.name}</Status><span className="wf-job__state">{label}</span>
          </button>;
        })}
        {!row.jobs.length && <p className="wf-quiet">No jobs reported yet.</p>}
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
  const title = d?.message || failure?.step || failure?.tail.at(-1) || job.reason || job.conclusion.replaceAll('_', ' ');
  const open_source = () => {
    const state = useSpectra.getState();
    if (!d) return;
    if (state.repoId !== repoId || state.model?.scene.repo.head !== report.sha || !state.model.byPath.has(d.path)) {
      set_error('The source is no longer in this checkout. Refresh the repository.');
      return;
    }
    useDiagnostics.getState().show_at(d.path, d.line ?? 1, d.column ?? 1);
  };
  const when = <p className="wf-quiet">{job.started ? 'Started ' + new Date(job.started).toLocaleString() : 'Start time unavailable'}
    {job.finished && ' · Finished ' + time(job.finished)}</p>;
  return <section className="wf-card wf-detail" aria-label="Job details">
    <div className="wf-head"><h2>{job.name}</h2><Status label={result} /></div>
    {result === 'Failed' ? <>
      <div className="wf-failure">
        <p className="wf-failure__label">First failure{failure?.step && failure.step !== title && <span className="wf-quiet"> · {failure.step}</span>}</p>
        <h3>{title}</h3>
        {d?.line ? <>
          <p className="wf-place"><Drawn id="file" /><code>{d.path}:{d.line}</code></p>
          <button className="wf-open" onClick={open_source}><Drawn id="out" />Open source</button>
        </> : <p className="wf-quiet">No verified location in this checkout.</p>}
      </div>
      <details className="wf-log">
        <summary><Drawn id="chevron" />Job log</summary>
        {failure?.tail.length ? <pre>{failure.tail.join('\n')}</pre> :
          <p>{failure?.logUnavailable || (failure ? 'No log excerpt available.' : 'Log unavailable beyond the failed job limit.')}</p>}
        {when}
      </details>
    </> : <div className="wf-failure">{active && <p>Reason · {job.reason || 'Unknown'}</p>}{when}</div>}
    {job.actions && job.url ? <button className="wf-link" onClick={() => void view_job(repoId, job.id).catch((e: unknown) => set_error(error_text(e)))}>View job on GitHub<Drawn id="out" /></button>
      : job.url ? <code>{job.url}</code> : <span className="wf-quiet">Job link unavailable</span>}
    {error && <p role="alert">{error} {job.url}</p>}
  </section>;
}
