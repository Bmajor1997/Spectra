import { useCallback, useEffect, useRef, useState } from 'react';
import { bridge, type AgentConnections } from '../bridge';
import type { BoardView } from '../agents/assignments';
import { connection_steps } from '../agents/connections';
import { AGENT_NAME } from '../agents/conversation';
import { useNotifications } from '../state/notifications';
import { STEPS, STEP_TITLE, completed, useOnboarding } from '../state/onboarding';
import { useShell, type Workspace } from '../state/shell';
import { useSpectra } from '../state/store';
import { OPERATING } from './operating';

/** Agent CLIs and the offline profile, read once per opening (PATH lookup only; no CLI is run). */
function useConnections(open: boolean) {
  const [state, set_state] = useState<{ data: AgentConnections | null; error: string | null; loading: boolean }>({
    data: null,
    error: null,
    loading: false,
  });
  const read = useCallback(() => {
    if (!bridge.canRunAgents) return;
    set_state((s) => ({ ...s, loading: true }));
    bridge
      .agent_connections()
      .then((data) => set_state({ data, error: null, loading: false }))
      .catch((e: unknown) => set_state({ data: null, error: String(e), loading: false }));
  }, []);
  useEffect(() => {
    if (open) read();
  }, [open, read]);
  return { ...state, read };
}

/** How many assignments the open repository has (desktop only). */
function useAssignmentCount(repoId: string | null, active: boolean) {
  const [count, set_count] = useState<number | null>(null);
  const read = useCallback(async () => {
    if (!repoId || bridge.kind !== 'tauri') return set_count(null);
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const board = await invoke<BoardView>('assignments_list', { repoId });
      set_count(board.items.length);
    } catch {
      set_count(null);
    }
  }, [repoId]);
  useEffect(() => {
    if (active) void read();
  }, [active, read]);
  return { count, read };
}

/**
 * The first-run guide (brief §33). Each step checks real state; nothing here
 * installs software, changes agent configuration or changes Guardian policy.
 * Those stay on their own pages, behind their own confirmations.
 */
export function Onboarding({ on_open_repository }: { on_open_repository: () => void }) {
  const o = useOnboarding();
  const repoId = useSpectra((s) => s.repoId);
  const model = useSpectra((s) => s.model);
  const prefs = useSpectra((s) => s.prefs);
  const set_prefs = useSpectra((s) => s.set_prefs);
  const desktop = useNotifications((s) => s.desktop);
  const set_desktop = useNotifications((s) => s.set_desktop);
  const conn = useConnections(o.open);
  const assignments = useAssignmentCount(repoId, o.open && o.at === 'assignment');
  const heading = useRef<HTMLHeadingElement>(null);
  const { mark } = o;

  // Facts that complete a step by themselves.
  const found = conn.data?.agents.filter((a) => a.found) ?? [];
  useEffect(() => {
    if (found.length) mark('agents', 'done');
  }, [found.length, mark]);
  useEffect(() => {
    if (repoId) mark('repository', 'done');
  }, [repoId, mark]);
  useEffect(() => {
    if (assignments.count) mark('assignment', 'done');
  }, [assignments.count, mark]);

  useEffect(() => {
    if (o.open) heading.current?.focus();
  }, [o.open, o.at]);

  if (!o.open) return null;
  const i = STEPS.indexOf(o.at);
  const next = () => {
    if (o.at === 'welcome' || o.at === 'guardian' || o.at === 'preferences') mark(o.at, 'done');
    if (i < STEPS.length - 1) o.go(STEPS[i + 1]);
  };
  const skip = () => {
    mark(o.at, 'skipped');
    if (i < STEPS.length - 1) o.go(STEPS[i + 1]);
  };
  // Leaving the guide for a page keeps progress; "Setup guide" resumes it.
  const visit = (w: Workspace) => {
    o.pause();
    useShell.getState().go(w);
  };
  const canSkip = o.at === 'agents' || o.at === 'repository' || o.at === 'assignment';
  const done = o.marks[o.at];

  return (
    <div className="ob-backdrop">
      <section
        className="ob"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ob-title"
        onKeyDown={(e) => {
          // Keys stay in the guide: the app's global shortcuts (/, Escape, arrows) must not act behind it.
          e.stopPropagation();
          if (e.key === 'Escape') o.pause();
          // Tab cycles within the dialog (aria-modal): focus never moves to the app behind it.
          if (e.key === 'Tab') {
            const all = [
              ...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)'),
            ];
            const first = all[0];
            const last = all[all.length - 1];
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault();
              last?.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <nav className="ob-steps" aria-label="Setup steps">
          <p className="ob-count">
            {completed(o)} of {STEPS.length} complete
          </p>
          <ol>
            {STEPS.map((s, k) => (
              <li key={s}>
                <button
                  className={`ob-step${s === o.at ? ' ob-step--on' : ''}`}
                  aria-current={s === o.at ? 'step' : undefined}
                  onClick={() => o.go(s)}
                >
                  <span className={`ob-mark ob-mark--${o.marks[s] ?? 'open'}`} aria-hidden="true">
                    {o.marks[s] === 'done' ? '✓' : o.marks[s] === 'skipped' ? '–' : k + 1}
                  </span>
                  {STEP_TITLE[s]}
                  {o.marks[s] && <span className="visually-hidden"> ({o.marks[s]})</span>}
                </button>
              </li>
            ))}
          </ol>
        </nav>
        <div className="ob-body">
          <p className="ob-kicker">
            Step {i + 1} of {STEPS.length}
            {done === 'skipped' && ' · skipped'}
          </p>
          <h2 id="ob-title" className="ob-title" tabIndex={-1} ref={heading}>
            {STEP_TITLE[o.at]}
          </h2>

          {o.at === 'welcome' && (
            <>
              <p>
                Spectra shows a repository as a living star map and lets you direct Claude Code and Codex from one
                desktop app. Everything it shows comes from your files, Git, and what the agents report as they work.
              </p>
              <ul className="ob-list">
                <li>
                  Agents run as their own command-line tools, signed in with your own accounts. Spectra never reads
                  their credentials.
                </li>
                <li>Agent Guardian asks you before each run and records what happens.</li>
                <li>Spectra never shows an agent's private reasoning, only what it reports.</li>
              </ul>
              <p className="muted">
                This guide takes a few minutes. You can leave at any point with <b>Continue later</b> (or Escape) and
                resume from <b>Setup guide</b>.
              </p>
            </>
          )}

          {o.at === 'agents' && (
            <>
              <p>
                Spectra uses the Claude Code and Codex command-line tools already installed on this computer.{' '}
                <b>You need only one.</b> Connect whichever your subscription or preference allows.
              </p>
              {!bridge.canRunAgents ? (
                <p className="muted">Agents need the Spectra desktop app.</p>
              ) : conn.error ? (
                <p className="tone-error">The agent tools could not be checked: {conn.error}</p>
              ) : !conn.data ? (
                <p className="muted">Checking PATH…</p>
              ) : (
                <ul className="ob-agents">
                  {conn.data.agents.map((a) => (
                    <li key={a.agent}>
                      <strong className={`who who--${a.agent}`}>{AGENT_NAME[a.agent]}</strong>{' '}
                      <span className={a.found ? 'tone-ok' : 'muted'}>{a.found ? 'found' : 'not found'}</span>
                      {!a.found && (
                        <ol className="ob-list">
                          {connection_steps(a, conn.data!).map((g) => (
                            <li key={g}>{g}</li>
                          ))}
                        </ol>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <p className="muted">
                Spectra finds each tool on PATH without running it, so sign-in is checked only when a run starts.
              </p>
              <button className="btn btn--ghost" onClick={conn.read} disabled={conn.loading}>
                {conn.loading ? 'Checking…' : 'Check again'}
              </button>
            </>
          )}

          {o.at === 'guardian' && (
            <>
              <p>
                Guardian decides, on this computer and without an AI model, whether each agent run may start. How the
                run is then held depends on the mode:
              </p>
              <dl className="ob-modes">
                <dt>Enforced isolation</dt>
                <dd>
                  The operating system confines the run: the <b>offline profile</b> starts the agent in a bubblewrap
                  sandbox with no network, no home folder and no access to your worktree, and <b>controlled tasks</b>{' '}
                  run in a Docker container you opt into. These limits come from the operating system, not from the
                  agent's cooperation.
                </dd>
                <dt>Monitoring only</dt>
                <dd>
                  The agent runs with your account's permissions. Guardian approves the launch, records what the agent
                  reports, and can stop the run, but it <b>does not contain it</b>. A file or network action can happen
                  before anything notices. Spectra labels these runs "Monitor only · unsandboxed".
                </dd>
              </dl>
              <p>
                On this computer:{' '}
                {!conn.data ? (
                  <span className="muted">{conn.error ? 'not checked' : 'checking…'}</span>
                ) : conn.data.offlineAvailable ? (
                  <span className="tone-ok">the offline profile is available (bubblewrap found).</span>
                ) : (
                  <span className="tone-warning">
                    the offline profile is not available
                    {conn.data.os === 'linux' ? ': bubblewrap is not installed.' : ': it exists on Linux only.'}
                  </span>
                )}
              </p>
              <p className="muted">
                Signed-in agent CLIs usually need the network, so most real runs use monitoring-only mode. Guardian asks
                you before that is turned on for a worktree, and nothing here changes it.
              </p>
            </>
          )}

          {o.at === 'repository' && (
            <>
              <p>
                Open a repository you are allowed to work on. Spectra reads it and its Git history on this computer;
                agents work in it only after you approve each run.
              </p>
              {repoId && model ? (
                <p className="tone-ok">Open: {model.nodes[0]?.name ?? repoId}.</p>
              ) : bridge.canPick ? (
                <button className="btn btn--primary" onClick={on_open_repository}>
                  Open repository…
                </button>
              ) : (
                <p className="muted">Opening a folder needs the Spectra desktop app.</p>
              )}
            </>
          )}

          {o.at === 'preferences' && (
            <>
              <fieldset className="ob-field">
                <legend>Layout</legend>
                {OPERATING.map((op) => (
                  <label key={op.id} className="ob-radio">
                    <input
                      type="radio"
                      name="ob-operating"
                      checked={prefs.operating === op.id}
                      onChange={() => set_prefs({ operating: op.id })}
                    />
                    <span>
                      <b>{op.label}</b> <span className="muted">{op.hint}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <label className="ob-radio">
                <input
                  type="checkbox"
                  checked={prefs.reducedMotion}
                  onChange={(e) => set_prefs({ reducedMotion: e.target.checked })}
                />
                <span>Reduced motion</span>
              </label>
              <label className="ob-radio">
                <input
                  type="checkbox"
                  checked={prefs.highContrast}
                  onChange={(e) => set_prefs({ highContrast: e.target.checked })}
                />
                <span>High contrast</span>
              </label>
              {bridge.canRunAgents && (
                <label className="ob-radio">
                  <input type="checkbox" checked={desktop} onChange={(e) => set_desktop(e.target.checked)} />
                  <span>Desktop notifications while Spectra is in the background</span>
                </label>
              )}
              <p className="muted">
                All of these can be changed later from the status bar, View settings and Notifications.
              </p>
            </>
          )}

          {o.at === 'assignment' && (
            <>
              <p>
                An assignment gives an agent an objective, a level of autonomy and the files in scope. Runs start at its
                level (Observer runs are read-only), files touched outside its scope are reported, and marking it
                complete is kept apart from independent verification.
              </p>
              {!repoId ? (
                <p className="muted">Open a repository first.</p>
              ) : assignments.count === null ? (
                <p className="muted">The Assignment Board could not be read here.</p>
              ) : assignments.count > 0 ? (
                <p className="tone-ok">
                  This repository has {assignments.count} assignment{assignments.count === 1 ? '' : 's'}.
                </p>
              ) : (
                <p>This repository has no assignment yet.</p>
              )}
              {repoId && (
                <p className="ob-actions-inline">
                  <button className="btn" onClick={() => visit('mission')}>
                    Open the Assignment Board
                  </button>
                  <button className="btn btn--ghost" onClick={() => void assignments.read()}>
                    Check again
                  </button>
                </p>
              )}
              <p className="muted">The board opens in Mission Control; come back with Setup guide when you are done.</p>
            </>
          )}

          {o.at === 'enter' && (
            <>
              <p>
                That is everything. Spectra opens Live Explorer, where the repository and agent activity appear in
                space.
              </p>
              <ul className="ob-list">
                {STEPS.filter((s) => s !== 'enter').map((s) => (
                  <li key={s}>
                    {STEP_TITLE[s]}:{' '}
                    {o.marks[s] === 'done' ? (
                      <span className="tone-ok">done</span>
                    ) : o.marks[s] === 'skipped' ? (
                      <span className="tone-warning">skipped</span>
                    ) : (
                      <span className="muted">not done</span>
                    )}
                  </li>
                ))}
              </ul>
              <p className="muted">Setup guide stays available in View settings and on the start screen.</p>
            </>
          )}

          <div className="ob-foot">
            <button className="btn btn--ghost" onClick={o.pause}>
              Continue later
            </button>
            <span className="spacer" />
            {i > 0 && (
              <button className="btn btn--ghost" onClick={() => o.go(STEPS[i - 1])}>
                Back
              </button>
            )}
            {canSkip && !done && (
              <button className="btn btn--ghost" onClick={skip}>
                Skip for now
              </button>
            )}
            {o.at === 'enter' ? (
              <button
                className="btn btn--primary"
                onClick={() => {
                  o.finish();
                  if (model) useShell.getState().go('explorer');
                }}
              >
                {model ? 'Enter the workspace' : 'Finish'}
              </button>
            ) : (
              <button className="btn btn--primary" onClick={next}>
                Continue
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

/** "Setup guide" button: resumes where the guide stopped. */
export function SetupGuideButton({
  className = 'btn btn--ghost',
  on_open,
}: {
  className?: string;
  /** Called after the guide opens (for example, to close the menu it was opened from). */
  on_open?: () => void;
}) {
  const o = useOnboarding();
  if (bridge.kind === 'web') return null;
  const n = completed(o);
  return (
    <button
      className={className}
      onClick={() => {
        o.show();
        on_open?.();
      }}
    >
      {o.finished ? 'Setup guide' : n ? `Resume setup (${n} of ${STEPS.length})` : 'Setup guide'}
    </button>
  );
}
