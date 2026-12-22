import { useState } from 'react';
import { bridge, type AgentKind } from '../bridge';
import { AGENT_NAME } from '../agents/conversation';
import { useAgents } from '../state/agents';
import { useDiagnostics, type CheckRun, type Problem } from '../state/diagnostics';
import { useSpectra } from '../state/store';
import { DockPicker } from './DockPicker';
import { openFromEvent } from './ContextMenu';
import { problemMenu } from './menus';

const NO_RUNS: CheckRun[] = [];
const SEVERITY_LABEL = { error: 'Error', warning: 'Warning', note: 'Note' } as const;

function location(p: Problem) {
  return `${p.path}${p.line ? `:${p.line}${p.column ? `:${p.column}` : ''}` : ''}`;
}

/** What the problem rests on, in words. Never an inference from who edited last. */
function evidence(p: Problem) {
  switch (p.source.kind) {
    case 'check':
      return p.security
        ? `Reported by the security scanner run as \`${p.source.command}\`; a scanner's finding is a lead to check, not proof`
        : `Reported by the check \`${p.source.command}\``;
    case 'agent':
      return `${AGENT_NAME[p.source.agent]} reported that its ${p.source.tool} tool failed on this file, in its own session output`;
    case 'git':
      return 'Git reports this file as unmerged (conflict markers may remain)';
  }
}

/** Prefill the agent composer. Nothing is sent until the user presses Send. */
function askAgent(agent: AgentKind, p: Problem, review: boolean) {
  const ask = review ? 'Please review this independently and suggest a fix' : 'Please fix this';
  const draft = `${ask}. ${SEVERITY_LABEL[p.severity]} at \`${location(p)}\`${p.code ? ` (${p.code})` : ''}: ${p.message}\n${evidence(p)}.`;
  useAgents.setState((s) => ({ consoleOpen: true, agent, draft, draftSeq: s.draftSeq + 1 }));
}

function ProblemRow({ p, open }: { p: Problem; open: boolean }) {
  const goTo = useDiagnostics((s) => s.goTo);
  const dismiss = useDiagnostics((s) => s.dismiss);
  const runCheck = useDiagnostics((s) => s.runCheck);
  const [error, setError] = useState<string | null>(null);
  const output = useDiagnostics((s) => {
    if (p.source.kind !== 'check') return null;
    const runs = s.runs.get(useSpectra.getState().repoId ?? '') ?? NO_RUNS;
    return runs.find((r) => p.source.kind === 'check' && r.command === p.source.command)?.result ?? null;
  });
  const original = p.source.kind === 'agent' ? p.source.agent : null;
  const agents: AgentKind[] = ['claude-code', 'codex'];
  return (
    <li className={`problem problem--${p.severity}${open ? ' is-open' : ''}`}>
      <button
        className="problem__head"
        onClick={() => goTo(p)}
        aria-expanded={open}
        onContextMenu={(e) => openFromEvent(e, 'Problem', problemMenu(p))}
        data-ctx
      >
        <span className="problem__sev" aria-label={SEVERITY_LABEL[p.severity]} />
        <span className="problem__msg">
          {p.security && <span className="problem__tag">Security</span>}
          {p.message || SEVERITY_LABEL[p.severity]}
        </span>
        <span className="problem__loc mono">{location(p)}</span>
      </button>
      {open && (
        <div className="problem__body">
          <div className="problem__evidence">
            {evidence(p)}
            {p.code ? ` · ${p.code}` : ''}.
          </div>
          {output && (
            <details>
              <summary>
                Output (exit {output.exitCode ?? '—'}
                {output.outputTruncated ? ', end only' : ''})
              </summary>
              <pre className="problem__output">{output.output}</pre>
            </details>
          )}
          <div className="problem__actions">
            <button
              className="btn btn--ghost"
              onClick={() => goTo(p)}
              title="Open the file at this location; press Edit to change it"
            >
              Fix manually
            </button>
            {agents.map((a) =>
              original === null || original === a ? (
                <button
                  key={a}
                  className={`btn btn--ghost agent-pick--${a}`}
                  onClick={() => askAgent(a, p, false)}
                  disabled={!bridge.canRunAgents}
                >
                  <span className="agent-dot" /> {original === a ? 'Ask the original agent' : `Ask ${AGENT_NAME[a]}`}
                </button>
              ) : (
                <button
                  key={a}
                  className={`btn btn--ghost agent-pick--${a}`}
                  onClick={() => askAgent(a, p, true)}
                  disabled={!bridge.canRunAgents}
                >
                  <span className="agent-dot" /> Independent review ({AGENT_NAME[a]})
                </button>
              ),
            )}
            {p.source.kind === 'check' && (
              <button
                className="btn btn--ghost"
                onClick={() =>
                  p.source.kind === 'check' &&
                  runCheck(p.source.command).catch((e) => setError(String(e?.message ?? e)))
                }
              >
                Re-run check
              </button>
            )}
            <button
              className="btn btn--ghost"
              onClick={() => dismiss(p.id)}
              title="Hide this problem; it is not marked as resolved"
            >
              Dismiss
            </button>
          </div>
          {error && <div className="console__error">{error}</div>}
        </div>
      )}
    </li>
  );
}

/** Problems list and verification checks, over the lower-right of the stage. */
/** `docked`: shown in a dock at the view's edge rather than floating over it. */
export function Problems({ docked = false }: { docked?: boolean }) {
  const open = useDiagnostics((s) => s.panelOpen);
  const setPanel = useDiagnostics((s) => s.setPanel);
  const repoId = useSpectra((s) => s.repoId);
  const problems = useDiagnostics((s) => (s.version, s.forRepo(repoId)));
  const selected = useDiagnostics((s) => s.selected);
  const runs = useDiagnostics((s) => (repoId ? (s.runs.get(repoId) ?? NO_RUNS) : NO_RUNS));
  const commands = useDiagnostics((s) => s.commands);
  const runCheck = useDiagnostics((s) => s.runCheck);
  const stopCheck = useDiagnostics((s) => s.stopCheck);
  const forgetCommand = useDiagnostics((s) => s.forgetCommand);
  const [command, setCommand] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** Run whose captured output is shown (also when nothing was located). */
  const [shown, setShown] = useState<number | null>(null);
  const [securityOnly, setSecurityOnly] = useState(false);
  if (!open) return null;

  const start = (cmd: string) => {
    setError(null);
    runCheck(cmd).then(
      () => setCommand(''),
      (e) => setError(String(e?.message ?? e)),
    );
  };
  const errors = problems.filter((p) => p.severity === 'error').length;
  const warnings = problems.filter((p) => p.severity === 'warning').length;
  const security = problems.filter((p) => p.security).length;
  const listed = securityOnly && security > 0 ? problems.filter((p) => p.security) : problems;

  return (
    <section className={`problems${docked ? ' problems--docked' : ''}`} aria-label="Problems">
      <header className="console__head">
        <strong>Problems</strong>
        <span className="muted">
          {errors} errors · {warnings} warnings
        </span>
        {security > 0 && (
          <button
            className={`btn btn--ghost problems__filter${securityOnly ? ' is-on' : ''}`}
            aria-pressed={securityOnly}
            onClick={() => setSecurityOnly(!securityOnly)}
            title="Show only security scanner findings"
          >
            Security {security}
          </button>
        )}
        <span className="spacer" />
        <span className="muted problems__keys">F8 next · Shift+F8 previous</span>
        <DockPicker panel="problemsDock" label="Problems" />
        <button className="icon-btn" onClick={() => setPanel(false)} aria-label="Close problems">
          ×
        </button>
      </header>
      <form
        className="problems__check"
        onSubmit={(e) => {
          e.preventDefault();
          if (command.trim()) start(command);
        }}
      >
        <input
          className="search__input mono"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          placeholder={
            bridge.canRunChecks ? 'Check command, e.g. npx tsc --noEmit' : 'Checks need the Spectra desktop app'
          }
          disabled={!bridge.canRunChecks}
          aria-label="Check command"
          list="spectra-check-commands"
          spellCheck={false}
        />
        <datalist id="spectra-check-commands">
          {commands.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <button className="btn btn--primary" disabled={!bridge.canRunChecks || !command.trim()}>
          Run
        </button>
      </form>
      <p className="problems__hint">
        Runs one program in the repository root, without a shell, only when you press Run. Its output is parsed for file
        locations (tsc, eslint, rustc/cargo, gcc/clang, mypy/ruff, pytest, Python tracebacks). Security scanner reports
        printed as SARIF (e.g. <code>semgrep scan --sarif</code>, <code>trivy fs --format sarif .</code>) or by{' '}
        <code>npm audit --json</code> become security findings; Spectra installs no scanner.
      </p>
      {error && <div className="console__error">{error}</div>}
      {(runs.length > 0 || commands.length > 0) && (
        <ul className="problems__runs">
          {runs.map((r) => (
            <li key={r.runId} className="run">
              <code className="run__cmd">{r.command}</code>
              {r.result === null ? (
                <>
                  <span className="muted">running…</span>
                  <button className="btn btn--ghost" onClick={() => void stopCheck(r.runId)}>
                    Stop
                  </button>
                </>
              ) : (
                <>
                  <span className={r.result.exitCode === 0 ? 'run__ok' : 'run__bad'}>
                    {r.result.timedOut
                      ? 'timed out'
                      : r.result.exitCode === null
                        ? 'stopped'
                        : `exit ${r.result.exitCode} · ${
                            r.result.scanner
                              ? `${r.result.scanner.tool} report, ${r.result.scanner.findings} finding${r.result.scanner.findings === 1 ? '' : 's'}${r.result.scanner.unplaced ? ` (+${r.result.scanner.unplaced} outside the repository)` : ''}`
                              : `${r.result.diagnostics.length} located${r.result.diagnosticsIncomplete ? ' (partial)' : ''}`
                          } · ${(r.result.durationMs / 1000).toFixed(1)} s`}
                  </span>
                  <button
                    className="btn btn--ghost"
                    onClick={() => setShown(shown === r.runId ? null : r.runId)}
                    aria-expanded={shown === r.runId}
                    disabled={!r.result.output}
                    title={r.result.output ? 'Show what the check printed' : 'The check printed nothing'}
                  >
                    Output
                  </button>
                  <button className="btn btn--ghost" onClick={() => start(r.command)}>
                    Re-run
                  </button>
                </>
              )}
              {r.result && shown === r.runId && (
                <pre className="problem__output run__output" aria-label={`Output of ${r.command}`}>
                  {r.result.outputTruncated ? '… (end only)\n' : ''}
                  {r.result.output}
                </pre>
              )}
            </li>
          ))}
          {commands
            .filter((c) => !runs.some((r) => r.command === c))
            .map((c) => (
              <li key={c} className="run">
                <code className="run__cmd">{c}</code>
                <span className="muted">saved</span>
                <button className="btn btn--ghost" onClick={() => start(c)} disabled={!bridge.canRunChecks}>
                  Run
                </button>
                <button className="icon-btn" onClick={() => forgetCommand(c)} aria-label={`Forget ${c}`}>
                  ×
                </button>
              </li>
            ))}
        </ul>
      )}
      <ul className="problems__list">
        {problems.length === 0 && (
          <li className="console__empty">
            No problems observed. Problems come from checks you run, agent tool failures and merge conflicts.
          </li>
        )}
        {listed.map((p) => (
          <ProblemRow key={p.id} p={p} open={p.id === selected} />
        ))}
      </ul>
    </section>
  );
}
