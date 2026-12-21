import { useEffect, useMemo, type ReactNode } from 'react';
import { bridge, type AgentKind } from '../bridge';
import { AGENT_NAME } from '../agents/conversation';
import { relay } from '../agents/relay';
import { useAgents } from '../state/agents';
import { useDiagnostics, type CheckRun } from '../state/diagnostics';
import { guardianStatus, useGuardianReport } from '../state/guardian';
import { useShell, type Workspace } from '../state/shell';
import { useSpectra } from '../state/store';
import { Guardian, MissionControl } from './Relay';
import { SourceControl } from './SourceControl';

const AGENTS: AgentKind[] = ['claude-code', 'codex'];
const NO_RUNS: CheckRun[] = [];

function Page({ title, lead, children }: { title: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <section className="page" aria-label={title}>
      <header className="page__head">
        <h1 className="page__title">{title}</h1>
        {lead && <p className="page__lead">{lead}</p>}
      </header>
      {children}
    </section>
  );
}

function Card({
  title,
  action,
  children,
}: {
  title: string;
  /** Go to a workspace, then optionally open something there. */
  action?: { label: string; to: Workspace; then?: () => void };
  children: ReactNode;
}) {
  const go = useShell((s) => s.go);
  return (
    <article className="card">
      <header className="card__head">
        <h2 className="card__title">{title}</h2>
        {action && (
          <button className="btn btn--ghost card__action" onClick={() => (go(action.to), action.then?.())}>
            {action.label} →
          </button>
        )}
      </header>
      {children}
    </article>
  );
}

const DesktopOnly = ({ what }: { what: string }) => (
  <p className="muted">{what} needs the Spectra desktop app; this browser bridge has no native runtime.</p>
);

/** Repository sessions, newest activity first, from the real transcripts. */
function useSessions(repoId: string | null) {
  const version = useAgents((s) => s.version);
  const conversations = useAgents((s) => s.conversations);
  return useMemo(() => {
    void version;
    if (!repoId) return [];
    return [...conversations]
      .filter(([k]) => k.startsWith(repoId + '/'))
      .map(([k, c]) => {
        const last = c.entries.at(-1);
        const lastRun = [...c.runs.values()].at(-1);
        return {
          key: k,
          name: k.slice(repoId.length + 1),
          agent: lastRun?.agent,
          running: c.running().length,
          status: c.running().length ? 'running' : (lastRun?.status ?? 'idle'),
          prompt: [...c.entries].reverse().find((e) => e.kind === 'prompt')?.text,
          at: last?.at ?? 0,
        };
      })
      .filter((s) => s.at > 0)
      .sort((a, b) => b.at - a.at);
  }, [repoId, conversations, version]);
}

const time = (at: number) => (at ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');

export function Overview() {
  const repoId = useSpectra((s) => s.repoId);
  const scene = useSpectra((s) => s.model?.scene);
  const conflicts = useSpectra((s) => s.model?.nodes.filter((n) => n.change === 'conflicted').length ?? 0);
  const availability = useAgents((s) => s.availability);
  const refresh = useAgents((s) => s.refreshAvailability);
  useAgents((s) => s.version);
  const sessions = useSessions(repoId);
  const problems = useDiagnostics((s) => s.forRepo(repoId));
  const runs = useDiagnostics((s) => (repoId ? (s.runs.get(repoId) ?? NO_RUNS) : NO_RUNS));
  const guardian = useGuardianReport(repoId);
  const status = guardianStatus(guardian.report, guardian.available);
  useEffect(() => {
    if (availability === null) void refresh();
  }, [availability, refresh]);
  if (!scene || !repoId) return null;
  const pending = relay.records.filter((a) => a.repo === repoId && a.status === 'pending');
  const errors = problems.filter((p) => p.severity === 'error').length;
  const warnings = problems.filter((p) => p.severity === 'warning').length;
  const { repo, stats } = scene;
  const current = repo.worktrees.find((w) => w.isCurrent);

  return (
    <Page
      title="Overview"
      lead="What needs your attention in this repository. Everything here comes from observed state; nothing is estimated."
    >
      <div className="cards">
        <Card title="Repository" action={{ label: 'Live Explorer', to: 'explorer' }}>
          <dl className="facts">
            <dt>Name</dt>
            <dd>{repo.name}</dd>
            <dt>Branch</dt>
            <dd className="mono">{repo.isGit ? (repo.branch ?? `detached ${repo.head?.slice(0, 7) ?? ''}`) : 'not a git repository'}</dd>
            <dt>Worktree</dt>
            <dd className="mono" title={current?.path ?? repo.root}>
              {current?.path ?? repo.root}
              {repo.worktrees.length > 1 ? ` (${repo.worktrees.length} worktrees)` : ''}
            </dd>
            <dt>Indexed</dt>
            <dd>
              {stats.files} files · {stats.dirs} folders{stats.truncated ? ' · truncated' : ''}
            </dd>
          </dl>
        </Card>

        <Card title="Uncommitted changes" action={{ label: 'Source Control', to: 'source-control' }}>
          <p className={`stat${stats.changed ? ' stat--warning' : ''}`}>{stats.changed}</p>
          <p className="muted">
            {stats.changed ? 'changed files in the working tree' : 'Working tree is clean.'}
            {conflicts ? ` · ${conflicts} with merge conflicts` : ''}
          </p>
        </Card>

        <Card title="Diagnostics" action={{ label: 'Open problems', to: 'explorer', then: () => useDiagnostics.getState().setPanel(true) }}>
          <p className="stat-row">
            <span className={`stat${errors ? ' stat--error' : ''}`}>{errors}</span>
            <span className="muted">errors</span>
            <span className={`stat${warnings ? ' stat--warning' : ''}`}>{warnings}</span>
            <span className="muted">warnings</span>
          </p>
          {runs.length ? (
            <ul className="list">
              {runs.slice(0, 3).map((r) => (
                <li key={r.runId} className="list__row">
                  <code className="list__main">{r.command}</code>
                  <span className={r.result === null ? 'muted' : r.result.exitCode === 0 ? 'tone-ok' : 'tone-error'}>
                    {r.result === null ? 'running' : r.result.exitCode === null ? 'stopped' : `exit ${r.result.exitCode}`}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No checks run in this session. Run one from the Problems panel in Live Explorer.</p>
          )}
        </Card>

        <Card title="Agents" action={{ label: 'Communication', to: 'communication' }}>
          <ul className="list">
            {AGENTS.map((a) => {
              const found = availability?.find((x) => x.agent === a);
              const working = sessions.filter((s) => s.agent === a && s.running).length;
              return (
                <li key={a} className="list__row">
                  <span className={`who who--${a}`}>{AGENT_NAME[a]}</span>
                  <span className="list__main muted">
                    {!bridge.canRunAgents
                      ? 'desktop app only'
                      : availability === null
                        ? 'checking…'
                        : found?.found
                          ? `found${found.version ? ` · ${found.version}` : ''}`
                          : 'not found on PATH'}
                  </span>
                  {working > 0 && <span className="tone-ok">{working} working</span>}
                </li>
              );
            })}
          </ul>
        </Card>

        <Card title="Pending approvals" action={{ label: 'Mission Control', to: 'mission' }}>
          <p className={`stat${pending.length ? ' stat--warning' : ''}`}>{pending.length}</p>
          <p className="muted">{pending.length ? 'Relay handoffs wait for your decision.' : 'Nothing is waiting for you.'}</p>
        </Card>

        <Card title="Guardian" action={{ label: 'Guardian', to: 'guardian' }}>
          <p className={`guardian-line tone-${status.tone}`}>{status.label}</p>
          <p className="muted">{status.detail}</p>
          {guardian.error && <p className="tone-error">{guardian.error}</p>}
        </Card>

        <Card title="Recent conversations" action={{ label: 'Communication', to: 'communication' }}>
          {sessions.length ? (
            <ul className="list">
              {sessions.slice(0, 5).map((s) => (
                <li key={s.key} className="list__row">
                  <span className={`who${s.agent ? ` who--${s.agent}` : ''}`}>{s.name}</span>
                  <span className="list__main muted">{s.prompt?.slice(0, 80) ?? '—'}</span>
                  <span className={s.status === 'running' ? 'tone-ok' : s.status === 'failed' ? 'tone-error' : 'muted'}>{s.status}</span>
                  <span className="muted mono">{time(s.at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No conversations in this session yet. Conversations are kept in memory until Spectra closes.</p>
          )}
        </Card>
      </div>
    </Page>
  );
}

export function MissionPage() {
  const repoId = useSpectra((s) => s.repoId);
  const model = useSpectra((s) => s.model);
  const go = useShell((s) => s.go);
  const sessions = useSessions(repoId);
  if (!repoId) return null;
  const show = (path: string) => {
    const i = model?.byPath.get(path);
    if (i === undefined) return;
    go('explorer');
    useSpectra.getState().select(i);
    useSpectra.getState().focusNode(i);
  };
  return (
    <Page
      title="Mission Control"
      lead="Supervision across agents in this repository: active sessions, Relay handoffs waiting for you, and the Relay history. Supervision covers dispatch only; agent CLIs act under their own settings."
    >
      <div className="cards cards--wide">
        <Card title="Active sessions" action={{ label: 'Communication', to: 'communication' }}>
          {sessions.filter((s) => s.running).length ? (
            <ul className="list">
              {sessions
                .filter((s) => s.running)
                .map((s) => (
                  <li key={s.key} className="list__row">
                    <span className={`who${s.agent ? ` who--${s.agent}` : ''}`}>{s.name}</span>
                    <span className="list__main muted">{s.prompt?.slice(0, 100)}</span>
                  </li>
                ))}
            </ul>
          ) : (
            <p className="muted">No agent is running in this repository.</p>
          )}
        </Card>
        <Card title="Relay and approvals">
          {bridge.canRunAgents ? <MissionControl repo={repoId} show={show} withGuardian={false} /> : <DesktopOnly what="Relay" />}
        </Card>
      </div>
    </Page>
  );
}

export function GuardianPage() {
  const repoId = useSpectra((s) => s.repoId);
  const guardian = useGuardianReport(repoId);
  const status = guardianStatus(guardian.report, guardian.available);
  if (!repoId) return null;
  return (
    <Page
      title="Guardian"
      lead={
        <>
          Status for this worktree: <strong className={`tone-${status.tone}`}>{status.label}</strong>. {status.detail}
        </>
      }
    >
      <div className="cards cards--wide">
        <Card title="Controls, incidents and audit">
          {guardian.available ? <Guardian key={repoId} repo={repoId} open /> : <DesktopOnly what="Guardian" />}
        </Card>
        <Card title="What Guardian enforces today">
          <ul className="plain">
            <li>Native approval before each managed agent launch, Relay handoff, save, check and Git write.</li>
            <li>Offline profile (Linux): no provider network, no host worktree or home access, CPU, memory and process limits.</li>
            <li>Stop one run, this worktree, or all managed agents; quarantine of a session after an incident.</li>
            <li>Hash-linked local audit receipts.</li>
          </ul>
          <p className="muted">
            Not enforced: monitored CLI sessions are unsandboxed; there is no network destination broker, spending limit or OS sandbox on
            Windows or macOS. See docs/GUARDIAN.md.
          </p>
        </Card>
      </div>
    </Page>
  );
}

export function SourceControlPage() {
  const repoId = useSpectra((s) => s.repoId);
  if (!repoId) return null;
  return (
    <Page
      title="Source Control"
      lead="Stage, commit, branch, worktrees and GitHub status. Every write asks for confirmation; nothing is pushed or merged automatically."
    >
      {bridge.kind === 'tauri' ? <SourceControl key={repoId} repoId={repoId} page /> : <DesktopOnly what="Source control" />}
    </Page>
  );
}

const PLANNED_TEXT: Record<string, { title: string; body: string }> = {
  genesis: {
    title: 'Editor Genesis',
    body: 'Live creation views, a filesystem watcher and historical source inspection are not implemented yet. Today, source panels in Live Explorer poll the open files for external changes, and agent file events light stars as they happen.',
  },
  replay: {
    title: 'Replay',
    body: 'Replay needs a persistent event timeline, which Spectra does not record yet. Conversations and activity are kept in memory only until the app closes; nothing here would be real history.',
  },
  notifications: {
    title: 'Notifications',
    body: 'A notification centre is not implemented yet. Agent unread markers, problem counts and Guardian status appear in the sidebar and status bar.',
  },
};

export function PlannedPage({ workspace }: { workspace: Workspace }) {
  const t = PLANNED_TEXT[workspace];
  return (
    <Page title={t.title} lead="Not available yet.">
      <div className="cards">
        <Card title="Status" action={{ label: 'Live Explorer', to: 'explorer' }}>
          <p>{t.body}</p>
        </Card>
      </div>
    </Page>
  );
}
