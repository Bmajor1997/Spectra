import type { ReactNode } from 'react';
import { useAgents } from '../state/agents';
import { useDiagnostics, type CheckRun } from '../state/diagnostics';
import { readiness, type Fact } from '../state/readiness';
import { useSpectra } from '../state/store';
import { show_problems, useViews } from '../state/views';

const NONE: CheckRun[] = [];
const WORD: Record<Fact['state'], [string, string]> = {
  yes: ['Yes', 'tone-ok'],
  no: ['Not yet', 'tone-warning'],
  unknown: ['Unknown', 'muted'],
};

const run_outcome = (r: CheckRun) =>
  r.result === null ? 'running' : r.result.exitCode === 0 ? 'passed' : r.result.exitCode === null ? 'stopped' : `failed · exit ${r.result.exitCode}`;

/** Review, step 2: what ran here, and the way to run more. The Problems drawer does the work, beside the map. */
export function ReviewChecks({ repoId }: { repoId: string }) {
  const runs = useDiagnostics((s) => s.runs.get(repoId) ?? NONE);
  const problems = useDiagnostics((s) => s.for_repo(repoId));
  const open = useDiagnostics((s) => s.panelOpen);
  // Open behind a panel that covers the map is not shown.
  const covered = useViews((s) => s.mapHidden);
  const shown = open && !covered;
  const count = (severity: string) => problems.filter((p) => p.severity === severity).length;
  return (
    <section className="review__card" aria-label="Checks">
      <h2>Checks in this session</h2>
      {runs.length ? (
        <ul className="list">
          {runs.slice(0, 8).map((r) => (
            <li key={r.runId} className="list__row">
              <code className="list__main">{r.command}</code>
              <span className={r.result === null ? 'muted' : r.result.exitCode === 0 ? 'tone-ok' : 'tone-error'}>
                {run_outcome(r)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">None yet. Run one, or read GitHub’s, in Problems.</p>
      )}
      <p>
        {count('error')} errors · {count('warning')} warnings
      </p>
      <button className="btn" aria-expanded={shown} onClick={() => show_problems(!shown)}>
        {shown ? 'Hide problems and checks' : 'Open problems and checks'}
      </button>
    </section>
  );
}

/** Review, step 5: what Spectra knows, then what only GitHub can say (`children`). */
export function ReadyToMerge({
  repoId,
  conflicts: listed,
  changed: files,
  children,
}: {
  repoId: string;
  /** Conflicts in the last status Git gave; null when it gave none. */
  conflicts: number | null;
  /** Changed files in that status; null when it gave none. */
  changed: number | null;
  children: ReactNode;
}) {
  // The scan and the status can each be the newer one: what either found counts.
  const scanned = useSpectra((s) => s.model?.nodes.filter((n) => n.change === 'conflicted').length ?? 0);
  const count = useSpectra((s) => s.model?.scene.stats.changed ?? 0);
  const conflicts = Math.max(scanned, listed ?? 0) || (listed === null ? null : 0);
  const changed = Math.max(count, files ?? 0) || (files === null ? null : 0);
  const runs = useDiagnostics((s) => s.runs.get(repoId) ?? NONE);
  const problems = useDiagnostics((s) => s.for_repo(repoId));
  useAgents((s) => s.version);
  const running = [...useAgents.getState().conversations].reduce(
    (n, [k, c]) => n + (k.startsWith(repoId + '/') ? c.running().length : 0),
    0,
  );
  const set_step = useViews((s) => s.set_step);
  return (
    <>
      <section className="review__card" aria-label="On this computer">
        <h2>On this computer</h2>
        <ul className="review__facts">
          {readiness({ conflicts, changed, runs, problems, running }).map((f) => (
            <li key={f.id} className="review__fact">
              <span className={WORD[f.state][1]}>{WORD[f.state][0]}</span>
              <span>
                {f.text}{' '}
                {f.state !== 'yes' && (
                  <button className="btn btn--ghost" onClick={() => set_step(f.step)}>
                    Go to {f.step === 'checks' ? 'Checks' : 'Changes'}
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="review__card" aria-label="On GitHub">
        <h2>On GitHub</h2>
        <p className="muted">
          Reviews, required checks and branch protection are GitHub’s to decide, so ask it. Spectra does not merge: do
          that on GitHub.
        </p>
        {children}
      </section>
    </>
  );
}
