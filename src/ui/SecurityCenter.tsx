/**
 * Guardian's security center (Guardian redesign §3). Eight sections, each
 * built only from native state: the Guardian report, the session activity
 * feed, open authorization windows, agent conversations, the hash-linked
 * audit journal and the policy tables computed from the enforcing code.
 * Controls are the existing native ones; nothing here approves anything.
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { TalkInfo } from '../agents/talks';
import {
  clock,
  filterActivity,
  SECTIONS,
  SEVERITIES,
  SEVERITY,
  stamp,
  useCenter,
  type Activity,
  type Audit,
  type PendingInfo,
  type Policies,
  type Severity,
} from '../guardian/center';
import { guardianStatus, refreshGuardian, useGuardianReport, type GuardianReport } from '../state/guardian';
import { EmergencyStop, Guardian, Talks } from './Relay';

async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const api = await import('@tauri-apps/api/core');
  return api.invoke<T>(command, args);
}
const describe = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : 'Native request failed');

/** Poll a native read while mounted. */
function usePoll<T>(command: string, args: Record<string, unknown> | undefined, everyMs: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(args ?? {});
  useEffect(() => {
    let live = true;
    const read = () =>
      invoke<T>(command, JSON.parse(key) as Record<string, unknown>)
        .then((d) => live && (setData(d), setError(null)))
        .catch((e) => live && (setData(null), setError(describe(e))));
    void read();
    const t = window.setInterval(read, everyMs);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [command, key, everyMs]);
  return { data, error };
}

/** Keep the session's activity feed current while the center is open. */
function useActivityFeed() {
  const add = useCenter((s) => s.add);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      invoke<Activity[]>('guardian_activity', { after: useCenter.getState().feed.at(-1)?.seq ?? 0 })
        .then((a) => live && (add(a), setError(null)))
        .catch((e) => live && setError(describe(e)));
    void read();
    const t = window.setInterval(read, 2000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [add]);
  return error;
}

function Sev({ s }: { s: Severity }) {
  return (
    <span className={`sev sev--${s}`}>
      <span aria-hidden="true">{SEVERITY[s].glyph}</span> {SEVERITY[s].label}
    </span>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <article className="card">
      <header className="card__head">
        <h2 className="card__title">{title}</h2>
      </header>
      {children}
    </article>
  );
}

function Feed({ items, empty }: { items: Activity[]; empty: string }) {
  if (!items.length) return <p className="muted">{empty}</p>;
  return (
    <table className="sc-table">
      <thead>
        <tr>
          <th>Time</th>
          <th>Severity</th>
          <th>Category</th>
          <th>Who</th>
          <th>Outcome</th>
          <th>Affected</th>
        </tr>
      </thead>
      <tbody>
        {items.map((a) => (
          <tr key={a.seq}>
            <td className="mono">{clock(a.atMs)}</td>
            <td>
              <Sev s={a.severity} />
            </td>
            <td>{a.category}</td>
            <td>{a.actor}</td>
            <td>{a.outcome}</td>
            <td className="mono sc-resource">{a.resource}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const label = (s: { provider: string; slot: number }) =>
  `${s.provider === 'codex' ? 'CX' : s.provider === 'claude-code' ? 'CL' : s.provider}-${String(s.slot).padStart(2, '0')}`;

function Overview({
  report,
  status,
  pending,
  talks,
  feed,
  rules,
  stopped,
}: {
  report: GuardianReport | null;
  status: ReturnType<typeof guardianStatus>;
  pending: PendingInfo[];
  talks: TalkInfo[];
  feed: Activity[];
  rules: number | null;
  /** null when the emergency-stop state could not be read. */
  stopped: boolean | null;
}) {
  const go = useCenter((s) => s.go);
  const held = talks.filter((t) => t.state === 'held');
  const active = talks.filter((t) => t.state === 'active');
  const threats = (report?.incidents.length ?? 0) + held.length;
  const recent = filterActivity(feed, '', 'high').slice(0, 5);
  const Item = ({ k, v, to }: { k: string; v: ReactNode; to?: (typeof SECTIONS)[number] }) => (
    <div className="sc-fact">
      <dt>{k}</dt>
      <dd>
        {v}
        {to && (
          <button className="btn btn--ghost sc-link" onClick={() => go(to)}>
            {to} →
          </button>
        )}
      </dd>
    </div>
  );
  return (
    <div className="cards cards--wide">
      <Block title="Security overview">
        <dl className="sc-facts">
          <Item
            k="Protection status"
            v={
              <>
                <strong className={`tone-${status.tone}`}>{status.label}</strong>
                {stopped && <strong className="tone-warning"> · Emergency stop in force (all worktrees)</strong>}
                {stopped === null && <span className="tone-error"> · Emergency stop state unknown</span>}
              </>
            }
          />
          <Item
            k="Agents"
            v={
              report
                ? `${report.active.length} managed run${report.active.length === 1 ? '' : 's'} · ${report.monitored ? 'monitored, unsandboxed' : 'offline profile'}`
                : 'Unknown'
            }
            to="Agent Monitoring"
          />
          <Item k="Active threats" v={report ? (threats ? `${threats} need your review` : 'None reported') : 'Unknown'} to="Threats and Incidents" />
          <Item k="Pending authorizations" v={pending.length ? `${pending.length} open in Guardian windows` : 'None'} to="Authorizations" />
          <Item
            k="Quarantined agents"
            v={report ? (report.incidents.length ? report.incidents.map(([s]) => label(s)).join(', ') : 'None') : 'Unknown'}
            to="Quarantine and Recovery"
          />
          <Item
            k="Repository protection"
            v={
              report
                ? `${stopped ? 'All dispatch stopped' : report.paused ? 'Worktree stopped' : 'Dispatch allowed'} · protected paths refused · ${report.grants?.length ?? 0} session approval${report.grants?.length === 1 ? '' : 's'} in force`
                : 'Unknown'
            }
            to="Security Policies"
          />
          <Item
            k="Agent communication"
            v={`${rules === null ? 'Fixed-rule' : `${rules} fixed rules`} screening every conversation message · ${active.length} active · ${held.length} held`}
            to="Agent Monitoring"
          />
        </dl>
        <p className="muted">{status.detail}</p>
      </Block>
      <Block title="Recent security incidents (this session)">
        <Feed items={recent} empty="No high or critical events since Spectra started." />
      </Block>
    </div>
  );
}

function LiveActivity({ feed, error }: { feed: Activity[]; error: string | null }) {
  const [category, setCategory] = useState('');
  const [min, setMin] = useState<Severity>('informational');
  const categories = [...new Set(feed.map((a) => a.category))].sort();
  return (
    <Block title="Live security activity">
      <p className="muted">
        Every Guardian event since Spectra started, newest first, read from the native journal every two seconds. Kept in memory only;
        previews that look sensitive are withheld.
      </p>
      <div className="sc-filters">
        <label>
          Category{' '}
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All</option>
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          At least{' '}
          <select value={min} onChange={(e) => setMin(e.target.value as Severity)}>
            {SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {SEVERITY[s].label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      <div aria-live="polite" aria-relevant="additions">
        <Feed items={filterActivity(feed, category, min)} empty="No matching events yet." />
      </div>
    </Block>
  );
}

function Threats({ report, talks, feed }: { report: GuardianReport | null; talks: TalkInfo[]; feed: Activity[] }) {
  const held = talks.filter((t) => t.state === 'held');
  return (
    <div className="cards cards--wide">
      <Block title="Open threats">
        {!report && <p className="muted">Guardian's state is not available.</p>}
        {report && !report.incidents.length && !held.length && <p>None reported for this worktree.</p>}
        <ul className="plain">
          {report?.incidents.map(([s, why]) => (
            <li key={label(s)}>
              <Sev s="critical" /> {label(s)} quarantined: {why}
            </li>
          ))}
          {held.map((t) => (
            <li key={t.id}>
              <Sev s="high" /> Conversation {t.id} ({t.first} and {t.second}) held:{' '}
              {t.held.map((f) => `${f.rule} (“${f.evidence}”)`).join('; ')}
            </li>
          ))}
        </ul>
      </Block>
      <Block title="High and critical events (this session)">
        <Feed items={filterActivity(feed, '', 'high')} empty="None since Spectra started." />
      </Block>
    </div>
  );
}

function Authorizations({ report, pending, feed, repo }: { report: GuardianReport | null; pending: PendingInfo[]; feed: Activity[]; repo: string }) {
  const [error, setError] = useState('');
  return (
    <div className="cards cards--wide">
      <Block title="Waiting for your decision">
        {pending.length ? (
          <ul className="plain">
            {pending.map((p, i) => (
              <li key={`${p.title}:${i}`}>
                <Sev s={p.risk} /> {p.title} · {p.initiator} · {Math.ceil(p.expiresInMs / 1000)} s left
              </li>
            ))}
          </ul>
        ) : (
          <p>No open requests.</p>
        )}
        <p className="muted">Requests are answered only in their own Guardian window; this list cannot approve them.</p>
      </Block>
      <Block title="Approved for this session">
        {report?.grants?.length ? (
          <>
            <ul className="plain">
              {report.grants.map((g) => (
                <li key={g.operation}>
                  {g.operation}
                  {g.exact ? ' (only the identical action)' : ' (any use in this repository)'}
                </li>
              ))}
            </ul>
            <button
              className="btn"
              onClick={() =>
                void invoke('guardian_control', { repoId: repo, action: 'revoke-grants', epoch: 0, capacity: 1 })
                  .then(() => refreshGuardian())
                  .catch((e) => setError(describe(e)))
              }
            >
              Ask every time again
            </button>
          </>
        ) : (
          <p>None. Every operation asks.</p>
        )}
        {error && <p role="alert">{error}</p>}
      </Block>
      <Block title="Authorization history (this session)">
        <Feed items={filterActivity(feed, 'Authorization', 'informational')} empty="No authorization events yet." />
      </Block>
    </div>
  );
}

function AuditHistory() {
  const [audit, setAudit] = useState<Audit | null>(null);
  const [error, setError] = useState('');
  const load = () =>
    invoke<Audit>('guardian_audit')
      .then((a) => (setAudit(a), setError('')))
      .catch((e) => (setAudit(null), setError(describe(e))));
  useEffect(() => void load(), []);
  return (
    <Block title="Audit history">
      <p className="muted">
        The latest 200 receipts from Guardian's local journal, across sessions. Each receipt is SHA-256 linked to the one before it; the
        chain is checked again each time this list loads. Receipts store a digest of the subject, never prompts, file names or output.
      </p>
      <button className="btn" onClick={() => void load()}>
        Check and reload
      </button>
      {error && (
        <p role="alert">
          <Sev s="critical" /> {error}
        </p>
      )}
      {audit && (
        <>
          <p>
            ✓ Chain verified · {audit.receipts.length} receipts shown · <span className="mono">{audit.location}</span>
          </p>
          <table className="sc-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Severity</th>
                <th>Category</th>
                <th>Outcome</th>
                <th>Event</th>
                <th>Subject digest</th>
              </tr>
            </thead>
            <tbody>
              {audit.receipts.map((r, i) => (
                <tr key={`${r.atMs}:${i}`}>
                  <td className="mono">{stamp(r.atMs)}</td>
                  <td>
                    <Sev s={r.severity} />
                  </td>
                  <td>{r.category}</td>
                  <td>{r.outcome}</td>
                  <td className="mono">{r.event}</td>
                  <td className="mono">{r.subject}…</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Block>
  );
}

function Recovery({ report, feed, repo, stopped }: { report: GuardianReport | null; feed: Activity[]; repo: string; stopped: boolean | null }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const holds = !!report && (report.paused || report.incidents.length > 0);
  const release = () => {
    if (!report) return;
    setBusy(true);
    setError('');
    invoke('guardian_control', { repoId: repo, action: 'release', epoch: report.epoch, capacity: report.capacity })
      .then(() => refreshGuardian())
      .catch((e) => setError(describe(e)))
      .finally(() => setBusy(false));
  };
  const history = feed.filter((a) => ['Quarantine', 'Recovery', 'Emergency stop', 'Incident'].includes(a.category));
  return (
    <div className="cards cards--wide">
      <Block title="Quarantine">
        {!report && <p className="muted">Guardian's state is not available.</p>}
        {report && !holds && <p>Nothing is held in this worktree.</p>}
        <ul className="plain">
          {report?.paused && <li>This worktree is stopped: managed dispatch is refused until you release it.</li>}
          {report?.incidents.map(([s, why]) => (
            <li key={label(s)}>
              {label(s)}: {why}
            </li>
          ))}
        </ul>
        <button className="btn" disabled={busy || !holds || !!report?.active.length} onClick={release}>
          Review and release holds…
        </button>
        <p className="muted">
          Release asks in Guardian's window. Verify processes and changes first; nothing restarts automatically.
          {report?.active.length ? ' Stop the running agents before releasing.' : ''}
        </p>
        {error && <p role="alert">{error}</p>}
      </Block>
      <Block title="Emergency stop">
        <p>
          {stopped === null
            ? 'State unknown: it could not be read.'
            : stopped
              ? 'In force: new agent prompts are refused in every worktree until you resume dispatch.'
              : 'Not in force.'}
        </p>
        <div className="sc-row">
          <EmergencyStop />
        </div>
        <p className="muted">Stops dispatch and interrupts managed agents in every worktree. Changes are not undone.</p>
      </Block>
      <Block title="Stops, quarantines and recovery (this session)">
        <Feed items={[...history].reverse()} empty="None since Spectra started." />
      </Block>
    </div>
  );
}

function SecurityPolicies() {
  const { data, error } = usePoll<Policies>('guardian_policies', undefined, 60000);
  return (
    <div className="cards cards--wide">
      <Block title="Operations">
        <p className="muted">Computed from the code that enforces it (guardian::classify and guardian::scope). Anything not listed is refused.</p>
        {error && <p role="alert">{error}</p>}
        <table className="sc-table">
          <thead>
            <tr>
              <th>Operation</th>
              <th>Decision</th>
              <th>Approve for this session</th>
            </tr>
          </thead>
          <tbody>
            {data?.operations.map((o) => (
              <tr key={o.operation}>
                <td className="mono">{o.operation}</td>
                <td>{o.decision}</td>
                <td>{o.session}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Block>
      <Block title="Agent communication screening">
        <p className="muted">Fixed rules applied to every message in an agent conversation. High or critical holds the conversation.</p>
        <table className="sc-table">
          <thead>
            <tr>
              <th>Rule</th>
              <th>Isolated recipient</th>
              <th>Unsandboxed recipient</th>
              <th>Matches, for example</th>
            </tr>
          </thead>
          <tbody>
            {data?.screening.map((r) => (
              <tr key={r.rule}>
                <td>{r.rule}</td>
                <td>
                  <Sev s={r.isolated} />
                </td>
                <td>
                  <Sev s={r.unsandboxed} />
                </td>
                <td className="mono">{r.examples.join(' · ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Block>
      <Block title="Protected paths">
        <p>Saves, file creation and staging are refused for paths through:</p>
        <p className="mono">{data?.protected.join(' · ')}</p>
        <p className="muted">Checked against guardian::protected; the full rule also covers Guardian's own files and drive or UNC paths.</p>
      </Block>
      <Block title="Not enforced">
        <ul className="plain">
          <li>Monitored CLI sessions run unsandboxed under your account; Guardian records and can stop them but does not contain them.</li>
          <li>There is no network destination broker, spending limit or OS sandbox on Windows or macOS.</li>
          <li>Screening is fixed-rule matching; paraphrased or encoded attempts can pass it.</li>
          <li>Processes Spectra did not start are not controlled.</li>
        </ul>
      </Block>
    </div>
  );
}

export function SecurityCenter({ repo }: { repo: string }) {
  const section = useCenter((s) => s.section);
  const go = useCenter((s) => s.go);
  const guardian = useGuardianReport(repo);
  const status = guardianStatus(guardian.report, guardian.available, guardian.error);
  const feed = useCenter((s) => s.feed);
  const feedError = useActivityFeed();
  const pending = usePoll<PendingInfo[]>('guardian_pending', undefined, 2000).data ?? [];
  const talks = usePoll<TalkInfo[]>('relay_talks', { repoId: repo }, 3000).data ?? [];
  const policies = usePoll<Policies>('guardian_policies', undefined, 60000).data;
  // The global emergency stop is separate from the per-worktree report.
  const pause = usePoll<number | null>('agent_pause_state', undefined, 2000);
  const stopped = pause.error ? null : pause.data != null;
  const report = guardian.report;
  const onKey = (e: React.KeyboardEvent) => {
    const i = SECTIONS.indexOf(section);
    const next = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? i - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const s = SECTIONS[(next + SECTIONS.length) % SECTIONS.length];
    go(s);
    document.getElementById(`sc-tab-${SECTIONS.indexOf(s)}`)?.focus();
  };
  return (
    <div className="sc">
      <nav className="sc-nav" role="tablist" aria-label="Guardian sections" aria-orientation="vertical" onKeyDown={onKey}>
        {SECTIONS.map((s, i) => (
          <button
            key={s}
            id={`sc-tab-${i}`}
            role="tab"
            aria-selected={s === section}
            aria-controls="sc-panel"
            tabIndex={s === section ? 0 : -1}
            className={`sc-tab${s === section ? ' is-active' : ''}`}
            onClick={() => go(s)}
          >
            {s}
            {s === 'Threats and Incidents' && (report?.incidents.length ?? 0) + talks.filter((t) => t.state === 'held').length > 0 && (
              <span className="sc-badge" aria-label="needs review">
                ▲
              </span>
            )}
            {s === 'Authorizations' && pending.length > 0 && <span className="sc-badge">{pending.length}</span>}
          </button>
        ))}
      </nav>
      <div id="sc-panel" role="tabpanel" aria-labelledby={`sc-tab-${SECTIONS.indexOf(section)}`} className="sc-panel">
        {section === 'Overview' && (
          <Overview report={report} status={status} pending={pending} talks={talks} feed={feed} rules={policies?.screening.length ?? null} stopped={stopped} />
        )}
        {section === 'Live Activity' && <LiveActivity feed={feed} error={feedError} />}
        {section === 'Threats and Incidents' && <Threats report={report} talks={talks} feed={feed} />}
        {section === 'Authorizations' && <Authorizations report={report} pending={pending} feed={feed} repo={repo} />}
        {section === 'Agent Monitoring' && (
          <div className="cards cards--wide">
            <Block title="Managed agents and controls">
              <Guardian key={repo} repo={repo} open />
            </Block>
            <Block title="Agent conversations">
              <Talks repo={repo} />
              {!talks.length && <p className="muted">No conversations yet. Start one from Relay under an agent's reply.</p>}
            </Block>
          </div>
        )}
        {section === 'Audit History' && <AuditHistory />}
        {section === 'Quarantine and Recovery' && <Recovery report={report} feed={feed} repo={repo} stopped={stopped} />}
        {section === 'Security Policies' && <SecurityPolicies />}
      </div>
    </div>
  );
}
