import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { bridge, type AgentConnections, type AgentKind } from "../bridge";
import { LAUNCH, connection_facts, connection_steps } from "../agents/connections";
import { AGENT_NAME } from "../agents/conversation";
import { relay } from "../agents/relay";
import { useAgents } from "../state/agents";
import { useDiagnostics, type CheckRun } from "../state/diagnostics";
import { no_conversations_note, useHistory } from "../state/history";
import { guardian_status, useGuardianReport } from "../state/guardian";
import { useShell, useViewsShown, type Workspace } from "../state/shell";
import { useSpectra } from "../state/store";
import { REVIEW_STEPS, place_name, usePageTitle, useViews } from "../state/views";
import { WORKSPACE_ITEMS } from "./Sidebar";
import { ReviewCrumb } from "./Checks";
import { AssignmentBoard } from "./AssignmentBoard";
import { ExternalSessions } from "./ExternalSessions";
import { MissionControl } from "./Relay";
import { ResourceUsage } from "./ResourceUsage";
import { SecurityCenter } from "./SecurityCenter";
import { SourceControl } from "./SourceControl";
import { shown_path } from "./shownPath";

const AGENTS: AgentKind[] = ["claude-code", "codex"];
const NO_RUNS: CheckRun[] = [];

function Page({
  title,
  crumb,
  lead,
  how,
  children,
}: {
  title: string;
  /** Where the page belongs, above its title. */
  crumb?: ReactNode;
  lead?: ReactNode;
  /** The longer explanation, folded. Never what someone must know before acting: that is in `lead`. */
  how?: ReactNode;
  children: ReactNode;
}) {
  const name = usePageTitle(title);
  return (
    <section className="page" aria-label={name}>
      <header className="page__head">
        {crumb}
        <h1 className="page__title">{name}</h1>
        {lead && <p className="page__lead">{lead}</p>}
        {how && (
          <details className="how page__lead">
            <summary>How this works</summary>
            {how}
          </details>
        )}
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
  /** Go to a workspace, then optionally open something there. Without a label: the workspace's name. */
  action?: { label?: string; to: Workspace; then?: () => void };
  children: ReactNode;
}) {
  const go = useShell((s) => s.go);
  const views = useShell((s) => s.views);
  return (
    <article className="card">
      <header className="card__head">
        <h2 className="card__title">{title}</h2>
        {action && (
          <button
            className="btn btn--ghost card__action"
            onClick={() => (go(action.to), action.then?.())}
          >
            {action.label ??
              (views
                ? place_name(action.to)
                : WORKSPACE_ITEMS.find((w) => w.id === action.to)?.label)}{" "}
            →
          </button>
        )}
      </header>
      {children}
    </article>
  );
}

const DesktopOnly = ({ what }: { what: string }) => (
  <p className="muted">
    {what} needs the Spectra desktop app; this browser bridge has no native
    runtime.
  </p>
);

/** Repository sessions, newest activity first, from the real transcripts. */
function useSessions(repoId: string | null) {
  const version = useAgents((s) => s.version);
  const conversations = useAgents((s) => s.conversations);
  return useMemo(() => {
    void version;
    if (!repoId) return [];
    return [...conversations]
      .filter(([k]) => k.startsWith(repoId + "/"))
      .map(([k, c]) => {
        const last = c.entries.at(-1);
        const lastRun = [...c.runs.values()].at(-1);
        return {
          key: k,
          name: k.slice(repoId.length + 1),
          agent: lastRun?.agent,
          running: c.running().length,
          status: c.running().length ? "running" : (lastRun?.status ?? "idle"),
          prompt: [...c.entries].reverse().find((e) => e.kind === "prompt")
            ?.text,
          at: last?.at ?? 0,
        };
      })
      .filter((s) => s.at > 0)
      .sort((a, b) => b.at - a.at);
  }, [repoId, conversations, version]);
}

const format_time = (at: number) =>
  at
    ? new Date(at).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

export function Overview() {
  const repoId = useSpectra((s) => s.repoId);
  const scene = useSpectra((s) => s.model?.scene);
  const conflicts = useSpectra(
    (s) => s.model?.nodes.filter((n) => n.change === "conflicted").length ?? 0,
  );
  const availability = useAgents((s) => s.availability);
  const refresh = useAgents((s) => s.refresh_availability);
  useAgents((s) => s.version);
  const sessions = useSessions(repoId);
  const keepHistory = useHistory((s) => s.enabled);
  const problems = useDiagnostics((s) => s.for_repo(repoId));
  const runs = useDiagnostics((s) =>
    repoId ? (s.runs.get(repoId) ?? NO_RUNS) : NO_RUNS,
  );
  const guardian = useGuardianReport(repoId);
  const status = guardian_status(
    guardian.report,
    guardian.available,
    guardian.error,
  );
  useEffect(() => {
    if (availability === null) void refresh();
  }, [availability, refresh]);
  if (!scene || !repoId) return null;
  const pending = relay.records.filter(
    (a) => a.repo === repoId && a.status === "pending",
  );
  const errors = problems.filter((p) => p.severity === "error").length;
  const warnings = problems.filter((p) => p.severity === "warning").length;
  const { repo, stats } = scene;
  const current = repo.worktrees.find((w) => w.isCurrent);

  return (
    <Page
      title="Overview"
      lead="What needs your attention in this repository. Everything here comes from observed state; nothing is estimated."
    >
      <div className="cards">
        <Card
          title="Repository"
          action={{ to: "explorer" }}
        >
          <dl className="facts">
            <dt>Name</dt>
            <dd>{repo.name}</dd>
            <dt>Branch</dt>
            <dd className="mono">
              {repo.isGit
                ? (repo.branch ?? `detached ${repo.head?.slice(0, 7) ?? ""}`)
                : "not a git repository"}
            </dd>
            <dt>Worktree</dt>
            <dd className="mono" title={shown_path(current?.path ?? repo.root)}>
              {shown_path(current?.path ?? repo.root)}
              {repo.worktrees.length > 1
                ? ` (${repo.worktrees.length} worktrees)`
                : ""}
            </dd>
            <dt>Indexed</dt>
            <dd>
              {stats.files} files · {stats.dirs} folders
              {stats.truncated ? " · truncated" : ""}
            </dd>
          </dl>
        </Card>

        <Card
          title="Uncommitted changes"
          action={{ to: "source-control" }}
        >
          <p className={`stat${stats.changed ? " stat--warning" : ""}`}>
            {stats.changed}
          </p>
          <p className="muted">
            {stats.changed
              ? "changed files in the working tree"
              : "Working tree is clean."}
            {conflicts ? ` · ${conflicts} with merge conflicts` : ""}
          </p>
        </Card>

        <Card
          title="Diagnostics"
          action={{
            label: "Open problems",
            to: "explorer",
            then: () => useDiagnostics.getState().set_panel(true),
          }}
        >
          <p className="stat-row">
            <span className={`stat${errors ? " stat--error" : ""}`}>
              {errors}
            </span>
            <span className="muted">errors</span>
            <span className={`stat${warnings ? " stat--warning" : ""}`}>
              {warnings}
            </span>
            <span className="muted">warnings</span>
          </p>
          {runs.length ? (
            <ul className="list">
              {runs.slice(0, 3).map((r) => (
                <li key={r.runId} className="list__row">
                  <code className="list__main">{r.command}</code>
                  <span
                    className={
                      r.result === null
                        ? "muted"
                        : r.result.exitCode === 0
                          ? "tone-ok"
                          : "tone-error"
                    }
                  >
                    {r.result === null
                      ? "running"
                      : r.result.exitCode === null
                        ? "stopped"
                        : `exit ${r.result.exitCode}`}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">
              No checks run in this session. Run one from the Problems panel in
              Live Explorer.
            </p>
          )}
        </Card>

        <Card title="Agents" action={{ label: "Connections", to: "agents" }}>
          <ul className="list">
            {AGENTS.map((a) => {
              const found = availability?.find((x) => x.agent === a);
              const working = sessions.filter(
                (s) => s.agent === a && s.running,
              ).length;
              return (
                <li key={a} className="list__row">
                  <span className={`who who--${a}`}>{AGENT_NAME[a]}</span>
                  <span className="list__main muted">
                    {!bridge.canRunAgents
                      ? "desktop app only"
                      : availability === null
                        ? "checking…"
                        : found?.found
                          ? `found${found.version ? ` · ${found.version}` : ""}`
                          : "not found on PATH"}
                  </span>
                  {working > 0 && (
                    <span className="tone-ok">{working} working</span>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>

        <Card
          title="Pending approvals"
          action={{ to: "mission" }}
        >
          <p className={`stat${pending.length ? " stat--warning" : ""}`}>
            {pending.length}
          </p>
          <p className="muted">
            {pending.length
              ? "Relay handoffs wait for your decision."
              : "Nothing is waiting for you."}
          </p>
        </Card>

        <Card title="Guardian" action={{ to: "guardian" }}>
          <p className={`guardian-line tone-${status.tone}`}>{status.label}</p>
          <p className="muted">{status.detail}</p>
        </Card>

        <Card
          title="Recent conversations"
          action={{ to: "communication" }}
        >
          {sessions.length ? (
            <ul className="list">
              {sessions.slice(0, 5).map((s) => (
                <li key={s.key} className="list__row">
                  <span className={`who${s.agent ? ` who--${s.agent}` : ""}`}>
                    {s.name}
                  </span>
                  <span className="list__main muted">
                    {s.prompt?.slice(0, 80) ?? "—"}
                  </span>
                  <span
                    className={
                      s.status === "running"
                        ? "tone-ok"
                        : s.status === "failed"
                          ? "tone-error"
                          : "muted"
                    }
                  >
                    {s.status}
                  </span>
                  <span className="muted mono">{format_time(s.at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{no_conversations_note(keepHistory)}</p>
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
    go("explorer");
    useSpectra.getState().select(i);
    useSpectra.getState().focus_node(i);
  };
  return (
    <Page
      title="Mission Control"
      lead="Supervision covers dispatch only; agent CLIs act under their own settings."
      how="This page has the assignments in this repository, the active sessions, the Relay handoffs that wait for you, and the Relay history."
    >
      <article className="card ab-card-host" aria-label="Assignment Board">
        <header className="card__head">
          <h2 className="card__title">Assignment Board</h2>
        </header>
        {bridge.canRunAgents ? (
          <AssignmentBoard repo={repoId} />
        ) : (
          <DesktopOnly what="The Assignment Board" />
        )}
      </article>
      <div className="cards cards--wide">
        <Card
          title="Active sessions"
          action={{ to: "communication" }}
        >
          {sessions.filter((s) => s.running).length ? (
            <ul className="list">
              {sessions
                .filter((s) => s.running)
                .map((s) => (
                  <li key={s.key} className="list__row">
                    <span className={`who${s.agent ? ` who--${s.agent}` : ""}`}>
                      {s.name}
                    </span>
                    <span className="list__main muted">
                      {s.prompt?.slice(0, 100)}
                    </span>
                  </li>
                ))}
            </ul>
          ) : (
            <p className="muted">No agent is running in this repository.</p>
          )}
        </Card>
        <Card title="Relay and approvals">
          {bridge.canRunAgents ? (
            <MissionControl repo={repoId} show={show} withGuardian={false} />
          ) : (
            <DesktopOnly what="Relay" />
          )}
        </Card>
      </div>
      <article className="card" aria-label="Resource usage">
        <header className="card__head">
          <h2 className="card__title">Resource usage</h2>
        </header>
        {bridge.canRunAgents ? (
          <ResourceUsage repo={repoId} />
        ) : (
          <DesktopOnly what="Resource usage" />
        )}
      </article>
    </Page>
  );
}

export function ConnectionsPage() {
  const repoId = useSpectra((s) => s.repoId);
  const sessions = useSessions(repoId);
  const [state, set_state] = useState<{
    data: AgentConnections | null;
    error: string | null;
    loading: boolean;
  }>({
    data: null,
    error: null,
    loading: bridge.canRunAgents,
  });
  const refresh_availability = useAgents((s) => s.refresh_availability);
  const rescan = useCallback(() => {
    if (!bridge.canRunAgents) return;
    set_state((s) => ({ ...s, loading: true }));
    bridge
      .agent_connections()
      .then((data) => set_state({ data, error: null, loading: false }))
      .catch((e: unknown) =>
        set_state({ data: null, error: String(e), loading: false }),
      );
    void refresh_availability();
  }, [refresh_availability]);
  useEffect(rescan, [rescan]);
  const { data, error, loading } = state;
  return (
    <Page
      title="Agent Connections"
      lead="Setup and troubleshooting for Claude Code and Codex. Sign-in is not checked here."
      how="Spectra finds each CLI on PATH without running it and never reads its credentials, so it cannot tell whether you are signed in."
    >
      {!bridge.canRunAgents ? (
        <DesktopOnly what="Agent connections" />
      ) : (
        <>
          <p className="conn-bar">
            <button className="btn" onClick={rescan} disabled={loading}>
              {loading ? "Checking…" : "Rescan"}
            </button>
            {data && (
              <span className={data.offlineAvailable ? "tone-ok" : "muted"}>
                Offline profile on this computer:{" "}
                {data.offlineAvailable
                  ? "available (bubblewrap)"
                  : data.os === "linux"
                    ? "not available: bubblewrap is not installed"
                    : "not available: Linux only"}
              </span>
            )}
          </p>
          {error && (
            <p className="tone-error">
              Agent connections could not be read: {error}
            </p>
          )}
          <div className="cards cards--wide">
            {data?.agents.map((c) => {
              const running = sessions.filter(
                (s) => s.agent === c.agent && s.running,
              ).length;
              const steps = connection_steps(c, data);
              const launch = LAUNCH[c.agent];
              return (
                <article
                  key={c.agent}
                  className="card"
                  aria-label={AGENT_NAME[c.agent]}
                >
                  <header className="card__head">
                    <h2 className="card__title">
                      <span className={`who who--${c.agent}`}>
                        {AGENT_NAME[c.agent]}
                      </span>
                    </h2>
                    <span className={c.found ? "tone-ok" : "tone-warning"}>
                      {c.found ? "Found" : "Not found"}
                    </span>
                  </header>
                  <dl className="conn-facts">
                    {connection_facts(c, data.offlineAvailable, running).map((f) => (
                      <Fragment key={f.label}>
                        <dt>{f.label}</dt>
                        <dd
                          className={
                            f.tone === "neutral" ? "muted" : `tone-${f.tone}`
                          }
                        >
                          {f.value}
                        </dd>
                      </Fragment>
                    ))}
                  </dl>
                  {c.found && (
                    <>
                      <h3 className="conn-sub">What Spectra uses</h3>
                      <ul className="conn-list">
                        <li>
                          Streaming events: <code>{launch.events}</code>
                        </li>
                        <li>
                          Continuing a conversation:{" "}
                          <code>{launch.resume}</code>
                        </li>
                        <li>
                          Read-only runs (Observer level, verification):{" "}
                          <code>{launch.readOnly}</code>
                        </li>
                        <li>
                          Runs you allow to edit files:{" "}
                          <code>{launch.edit}</code>
                        </li>
                      </ul>
                      <p className="muted">
                        These are the arguments Spectra passes. Whether this
                        installed version accepts them is not checked until a
                        run starts; a refusal shows in the run's output.
                      </p>
                    </>
                  )}
                  {steps.length > 0 && (
                    <>
                      <h3 className="conn-sub">
                        {c.found
                          ? "If something does not work"
                          : "To connect it"}
                      </h3>
                      <ol className="conn-list">
                        {steps.map((s) => (
                          <li key={s}>{s}</li>
                        ))}
                      </ol>
                    </>
                  )}
                </article>
              );
            })}
          </div>
          {data && data.agents.every((c) => !c.found) && (
            <p className="muted">
              You need only one of the two. Spectra works with whichever you
              install.
            </p>
          )}
          {repoId && <ExternalSessions repoId={repoId} />}
        </>
      )}
    </Page>
  );
}

export function GuardianPage() {
  const repoId = useSpectra((s) => s.repoId);
  const guardian = useGuardianReport(repoId);
  const status = guardian_status(
    guardian.report,
    guardian.available,
    guardian.error,
  );
  if (!repoId) return null;
  return (
    <Page
      title="Guardian"
      lead={
        <>
          Status for this worktree:{" "}
          <strong className={`tone-${status.tone}`}>{status.label}</strong>.{" "}
          {status.detail}
        </>
      }
    >
      {guardian.available ? (
        <SecurityCenter repo={repoId} />
      ) : (
        <DesktopOnly what="Guardian" />
      )}
    </Page>
  );
}

export function SourceControlPage() {
  const repoId = useSpectra((s) => s.repoId);
  const views = useViewsShown();
  const step = useViews((s) => s.step);
  const target = useViews((s) => s.ciTarget);
  if (!repoId) return null;
  const checks = step === "checks" && (views || target?.repoId === repoId);
  return (
    <Page
      title={
        checks ? "Checks & Workflows" : views
          ? (REVIEW_STEPS.find((s) => s.id === step)?.label ?? "Review")
          : "Source Control"
      }
      crumb={checks ? <ReviewCrumb /> : undefined}
      lead={checks ? undefined : "Stage, commit, branch, worktrees and GitHub status. Guardian asks before every write; nothing is pushed or merged automatically."}
    >
      {bridge.kind === "tauri" ? (
        <SourceControl
          key={repoId}
          repoId={repoId}
          page
          step={views || checks ? step : undefined}
        />
      ) : (
        <DesktopOnly what="Source control" />
      )}
    </Page>
  );
}

const PLANNED_TEXT: Record<string, { title: string; body: string }> = {};

export function PlannedPage({ workspace }: { workspace: Workspace }) {
  const t = PLANNED_TEXT[workspace];
  return (
    <Page title={t.title} lead="Not available yet.">
      <div className="cards">
        <Card
          title="Status"
          action={{ to: "explorer" }}
        >
          <p>{t.body}</p>
        </Card>
      </div>
    </Page>
  );
}
