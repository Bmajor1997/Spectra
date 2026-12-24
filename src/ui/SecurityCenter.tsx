/**
 * Guardian's security center (Guardian redesign §3). Eight sections, each
 * built only from native state: the Guardian report, the session activity
 * feed, open authorization windows, agent conversations, the hash-linked
 * audit journal and the policy tables computed from the enforcing code.
 * Controls are the existing native ones; nothing here approves anything.
 */
import { counts_text, count_risks } from '../scene/risks';
import { useIncidents, useOpenRisks, useProtectedNodes } from '../state/lens';
import { ProtectionNote } from './MapFilter';
import { useRiskFeed } from '../state/risks';
import { RiskRows, useKnown } from './Risks';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { TalkInfo } from '../agents/talks';
import {
  filter_activity,
  GUARDIAN_GROUPS,
  SECTIONS,
  type Section,
  format_date_time,
  useCenter,
  type Activity,
  type Audit,
  type AnchorView,
  describe_anchor,
  type PendingInfo,
  type Policies,
} from '../guardian/center';
import { guardian_status, refresh_guardian, useGuardianReport, type GuardianReport } from '../state/guardian';
import { useSpectra } from '../state/store';
import { useShell } from '../state/shell';
import { EmergencyStop, GuardianControls, Conversations } from './Relay';
import { is_linked } from '../guardian/incidents';
import { IncidentCard } from './IncidentCard';
import { SecurityCard, ActivityTable, LiveActivity, SeverityBadge } from './securityParts';
import { Detached, DetachButton } from './Detached';

async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const api = await import('@tauri-apps/api/core');
  return api.invoke<T>(command, args);
}
const error_text = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : 'Native request failed');

/** Poll a native read while mounted. */
function usePoll<T>(command: string, args: Record<string, unknown> | undefined, everyMs: number) {
  const [data, set_data] = useState<T | null>(null);
  const [error, set_error] = useState<string | null>(null);
  const key = JSON.stringify(args ?? {});
  useEffect(() => {
    let live = true;
    const read = () =>
      invoke<T>(command, JSON.parse(key) as Record<string, unknown>)
        .then((d) => live && (set_data(d), set_error(null)))
        .catch((e) => live && (set_data(null), set_error(error_text(e))));
    void read();
    const t = window.setInterval(() => void read(), everyMs);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [command, key, everyMs]);
  return { data, error };
}

const session_label = (s: { provider: string; slot: number }) =>
  `${s.provider === 'codex' ? 'CX' : s.provider === 'claude-code' ? 'CL' : s.provider}-${String(s.slot).padStart(2, '0')}`;

function Overview({
  report,
  status,
  pending,
  talks,
  feed,
  rules,
  org,
  stopped,
}: {
  report: GuardianReport | null;
  status: ReturnType<typeof guardian_status>;
  pending: PendingInfo[];
  talks: TalkInfo[];
  feed: Activity[];
  rules: number | null;
  org: Policies['organization'] | null;
  /** null when the emergency-stop state could not be read. */
  stopped: boolean | null;
}) {
  const go = useCenter((s) => s.go);
  const held = talks.filter((t) => t.state === 'held');
  const active = talks.filter((t) => t.state === 'active');
  const found = count_risks(useOpenRisks().filter((r) => r.finding));
  const known = useKnown();
  const threats = (report?.incidents.length ?? 0) + held.length;
  const recent = filter_activity(feed, '', 'high').slice(0, 5);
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
      <SecurityCard title="Security overview">
        <dl className="sc-facts">
          <Item
            k="Protection status"
            v={
              <>
                <strong className={`tone-${status.tone}`}>{status.label}</strong>
                {stopped && !report?.stopped && <strong className="tone-warning"> · Emergency stop in force (all worktrees)</strong>}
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
          <Item
            k="Active threats"
            v={report ? (threats ? `${threats} need your review` : 'None reported') : 'Unknown'}
            to="Threats and Incidents"
          />
          <Item
            k="Found by scans"
            v={found ? `${counts_text(found.counts)}, unresolved` : known.sure ? 'None in the last scan' : 'Not known'}
            to="Threats and Incidents"
          />
          <Item
            k="Pending authorizations"
            v={pending.length ? `${pending.length} open in Guardian windows` : 'None'}
            to="Authorizations"
          />
          <Item
            k="Quarantined agents"
            v={
              report
                ? report.incidents.length
                  ? report.incidents.map(([s]) => session_label(s)).join(', ')
                  : 'None'
                : 'Unknown'
            }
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
          <Item
            k="Organization policy"
            v={
              org === null
                ? 'Unknown'
                : org.state === 'none'
                  ? 'None'
                  : org.state === 'locked'
                    ? 'Cannot be used: agent runs and remote writes are locked'
                    : `${org.organization ?? 'In effect'} · ${org.rules.length} restriction${org.rules.length === 1 ? '' : 's'}`
            }
            to="Security Policies"
          />
        </dl>
        <p className="muted">{status.detail}</p>
      </SecurityCard>
      <SecurityCard title="Recent security incidents (this session)">
        <ActivityTable items={recent} empty="No high or critical events since Spectra started." />
      </SecurityCard>
    </div>
  );
}

/** Ask Guardian to release this worktree's holds. */
function useRelease(report: GuardianReport | null, repo: string) {
  const [error, set_error] = useState('');
  const [busy, set_busy] = useState(false);
  const release = () => {
    if (!report) return;
    set_busy(true);
    set_error('');
    invoke('guardian_control', { repoId: repo, action: 'release', epoch: report.epoch, capacity: report.capacity })
      .then(() => refresh_guardian())
      .catch((e) => set_error(error_text(e)))
      .finally(() => set_busy(false));
  };
  return { error, release, blocked: busy || !!report?.active.length };
}

const NO_TALKS: TalkInfo[] = [];
function Threats({
  report,
  talks: talksRead,
  feed,
  repo,
}: {
  report: GuardianReport | null;
  /** Null until they are read, and while they cannot be. */
  talks: TalkInfo[] | null;
  feed: Activity[];
  repo: string;
}) {
  const talks = talksRead ?? NO_TALKS;
  // From this page's own report, as everything on it: the app's is read apart and may be older.
  const incidents = useIncidents(talks, report);
  const findings = useOpenRisks().filter((r) => r.finding);
  const failed = useRiskFeed((s) => s.failed);
  // A link to a finding opens its card: there can be thousands, so the others are lines in a list.
  const pointed = useCenter((s) => s.incident);
  const asOf = useCenter((s) => s.asOf);
  const [chosen, set_chosen] = useState<string | null>(null);
  useEffect(() => {
    if (pointed?.startsWith('scan:')) set_chosen(pointed);
  }, [pointed]);
  const finding = findings.find((f) => f.id === chosen);
  // A link to one that is over. Said only when all three were read since it was followed: a notice can be faster.
  const [then, set_then] = useState({ pointed, report, talksRead });
  if (then.pointed !== pointed) set_then({ pointed, report, talksRead });
  const scansRead = useRiskFeed((s) => s.repo === repo && s.scans !== null && !s.reading && !s.failed);
  const read = scansRead && !!report && !!talksRead && report !== then.report && talksRead !== then.talksRead;
  const gone = !!pointed && read && ![...incidents, ...findings].some((i) => is_linked(i, { incident: pointed, asOf }));
  const { error, release, blocked } = useRelease(report, repo);
  const go = useCenter((s) => s.go);
  return (
    <div className="cards cards--wide">
      {gone && (
        <p className="sc-gone" role="status">
          The incident that you followed is not open under that name: it was resolved or released, or a later scan
          describes it differently. What is open is listed here; the Activity Timeline has what became of it.
        </p>
      )}
      {!report && (
        <SecurityCard title="Open incidents">
          <p className="muted">Guardian&apos;s state is not available.</p>
        </SecurityCard>
      )}
      {report && !incidents.length && (
        <SecurityCard title="Held by Guardian">
          <p>No agent session is quarantined in this worktree.</p>
        </SecurityCard>
      )}
      {incidents.map((i) => (
        <IncidentCard key={i.id} incident={i}>
          {i.kind === 'quarantine' ? (
            <>
              <button className="btn" disabled={blocked || !report} onClick={release}>
                Review and release holds…
              </button>
              <p className="muted">
                {report?.active.length
                  ? 'Stop the running agents before releasing. '
                  : 'Check its changes first. Guardian asks in its own window, and nothing restarts by itself. '}
                {report && report.incidents.length > 1 && 'A release covers every quarantined agent in this worktree.'}
              </p>
              {error && <p role="alert">{error}</p>}
            </>
          ) : (
            <button className="btn" onClick={() => go('Agent Monitoring')}>
              Open the conversation
            </button>
          )}
        </IncidentCard>
      ))}
      {finding && <IncidentCard key={finding.id} incident={finding} />}
      <SecurityCard title="Found by security scans">
        {failed && <p role="alert">The saved findings could not be read. There may be more than are listed here.</p>}
        {findings.length ? (
          <RiskRows risks={findings} on_open={(r) => useCenter.getState().go('Threats and Incidents', r.id)} />
        ) : (
          <p className="muted">
            None open that Spectra knows of. Only a scan can find them: run one in Problems. No findings is not proof
            of safety.
          </p>
        )}
      </SecurityCard>
      <SecurityCard title="High and critical events (this session)">
        <ActivityTable items={filter_activity(feed, '', 'high')} empty="None since Spectra started." />
      </SecurityCard>
    </div>
  );
}

function Authorizations({
  report,
  pending,
  feed,
  repo,
}: {
  report: GuardianReport | null;
  pending: PendingInfo[];
  feed: Activity[];
  repo: string;
}) {
  const [error, set_error] = useState('');
  return (
    <div className="cards cards--wide">
      <SecurityCard title="Waiting for your decision">
        {pending.length ? (
          <ul className="plain">
            {pending.map((p, i) => (
              <li key={`${p.title}:${i}`}>
                <SeverityBadge s={p.risk} /> {p.title} · {p.initiator} · {Math.ceil(p.expiresInMs / 1000)} s left
              </li>
            ))}
          </ul>
        ) : (
          <p>No open requests.</p>
        )}
        <p className="muted">Requests are answered only in their own Guardian window; this list cannot approve them.</p>
      </SecurityCard>
      <SecurityCard title="Approved for this session">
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
                  .then(() => refresh_guardian())
                  .catch((e) => set_error(error_text(e)))
              }
            >
              Ask every time again
            </button>
          </>
        ) : (
          <p>None. Every operation asks.</p>
        )}
        {error && <p role="alert">{error}</p>}
      </SecurityCard>
      <SecurityCard title="Authorization history (this session)">
        <ActivityTable items={filter_activity(feed, 'Authorization', 'informational')} empty="No authorization events yet." />
      </SecurityCard>
    </div>
  );
}

function AuditHistory() {
  const [audit, set_audit] = useState<Audit | null>(null);
  const [error, set_error] = useState('');
  const [anchor, set_anchor] = useState<AnchorView | null>(null);
  const loads = useRef(0);
  const load = () => {
    // Only the latest load answers, and the fresh check wins over the last
    // result that came with the list, whichever arrives first.
    const n = ++loads.current;
    let checked = false;
    invoke<Audit>('guardian_audit')
      .then((a) => {
        if (n !== loads.current) return;
        set_audit(a);
        if (!checked) set_anchor(a.anchor);
        set_error('');
      })
      .catch((e) => n === loads.current && (set_audit(null), set_error(error_text(e))));
    // The key store is checked off the main thread; it can take a moment.
    invoke<AnchorView | null>('guardian_anchor_check')
      .then((a) => {
        if (n !== loads.current || !a) return;
        checked = true;
        set_anchor(a);
      })
      .catch(() => undefined);
  };
  const accept = () =>
    invoke<AnchorView>('guardian_anchor_accept')
      .then((a) => (set_anchor(a), load()))
      .catch((e) => error_text(e) !== 'Cancelled' && set_error(error_text(e)));
  useEffect(() => void load(), []);
  const checkpoint = describe_anchor(anchor);
  return (
    <SecurityCard title="Audit history">
      <p className="muted">
        The latest 200 receipts from Guardian's local journal, across sessions. Each receipt is SHA-256 linked to the
        one before it; the chain is checked again each time this list loads. Receipts store a digest of the subject,
        never prompts, file names or output. A checkpoint of the chain is also kept in the operating system's key store
        and checked every minute, so a rewrite of the journal files is detectable. It is not prevented: a program
        running as your user can usually change the key store too.
      </p>
      <button className="btn" onClick={() => void load()}>
        Check and reload
      </button>
      {error && (
        <p role="alert">
          <SeverityBadge s="critical" /> {error}
        </p>
      )}
      <p role={anchor?.state === 'mismatch' ? 'alert' : undefined}>
        <SeverityBadge s={checkpoint.severity} /> {checkpoint.text}
      </p>
      {anchor?.state === 'mismatch' && (
        <button className="btn" onClick={() => void accept()}>
          Accept the journal as it is now…
        </button>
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
                  <td className="mono">{format_date_time(r.atMs)}</td>
                  <td>
                    <SeverityBadge s={r.severity} />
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
    </SecurityCard>
  );
}

function Recovery({
  report,
  feed,
  repo,
  stopped,
  carded,
}: {
  report: GuardianReport | null;
  feed: Activity[];
  repo: string;
  stopped: boolean | null;
  /** The quarantines have their cards on this page already: they are not said twice. */
  carded: boolean;
}) {
  const { error, release, blocked } = useRelease(report, repo);
  const holds = !!report && (report.paused || report.incidents.length > 0);
  const history = feed.filter((a) => ['Quarantine', 'Recovery', 'Emergency stop', 'Incident'].includes(a.category));
  return (
    <div className="cards cards--wide">
      {!carded && <SecurityCard title="Quarantine">
        {!report && <p className="muted">Guardian's state is not available.</p>}
        {report && !holds && <p>Nothing is held in this worktree.</p>}
        <ul className="plain">
          {report?.paused && <li>This worktree is stopped: managed dispatch is refused until you release it.</li>}
          {report?.incidents.map(([s, why]) => (
            <li key={session_label(s)}>
              {session_label(s)}: {why}
            </li>
          ))}
        </ul>
        <button className="btn" disabled={blocked || !holds} onClick={release}>
          Review and release holds…
        </button>
        <p className="muted">
          Release asks in Guardian's window. Verify processes and changes first; nothing restarts automatically.
          {report?.active.length ? ' Stop the running agents before releasing.' : ''}
        </p>
        {holds && history.length === 0 && (
          <p className="muted">
            This hold was placed before Spectra last started. Its receipts are under Audit History; the journal keeps a
            digest of each event, not its reason.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </SecurityCard>}
      <SecurityCard title="Emergency stop">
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
      </SecurityCard>
      <SecurityCard title="Stops, quarantines and recovery (this session)">
        <ActivityTable items={[...history].reverse()} empty="None since Spectra started." />
      </SecurityCard>
    </div>
  );
}

function SecurityPolicies() {
  const model = useSpectra((s) => s.model);
  const protectedHere = useProtectedNodes(model);
  const here = model ? protectedHere.map((i) => model.nodes[i].path) : [];
  const { data, error } = usePoll<Policies>('guardian_policies', undefined, 60000);
  const org = data?.organization;
  return (
    <div className="cards cards--wide">
      {org && (
        <SecurityCard title="Organization policy">
          {org.state === 'none' && (
            <p>
              None. An administrator can add one at{' '}
              <span className="mono">{org.expectedPath ?? 'no known location'}</span>; it can only make Guardian
              stricter.
            </p>
          )}
          {org.state === 'active' && (
            <>
              <p>
                {org.organization ? `${org.organization}'s policy` : 'An organization policy'} is in effect, read from{' '}
                <span className="mono">{org.path}</span> when Spectra started.
              </p>
              {org.rules.length ? (
                <ul className="plain">
                  {org.rules.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              ) : (
                <p className="muted">It names no restrictions.</p>
              )}
            </>
          )}
          {org.state === 'locked' && (
            <p role="alert">
              The policy at <span className="mono">{org.path}</span> cannot be used: {org.problem}. Until an
              administrator fixes it, agent runs, remote writes and agent settings changes are refused and Guardian asks
              every time.
            </p>
          )}
          <p className="muted">
            Records on this computer belong to {data?.developer}: each account keeps its own journal and timeline. There
            are no shared organization records yet.
          </p>
        </SecurityCard>
      )}
      <SecurityCard title="Operations">
        <p className="muted">
          Computed from the code that enforces it (guardian::classify and guardian::scope). Anything not listed is
          refused.
        </p>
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
      </SecurityCard>
      <SecurityCard title="Agent communication screening">
        <p className="muted">
          Fixed rules applied to every message in an agent conversation. High or critical holds the conversation.
        </p>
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
                  <SeverityBadge s={r.isolated} />
                </td>
                <td>
                  <SeverityBadge s={r.unsandboxed} />
                </td>
                <td className="mono">{r.examples.join(' · ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </SecurityCard>
      <SecurityCard title="Protected paths">
        <p>Saves, file creation and staging are refused for paths through:</p>
        <p className="mono">{data?.protected.join(' · ')}</p>
        <ProtectionNote model={model} />
        <p className="muted">
          {here.length > 0 &&
            `In this repository: ${here.slice(0, 12).join(', ')}${here.length > 12 ? ` and ${here.length - 12} more` : ''}. They have a silver ring on the map. `}
          An agent in monitored mode runs under your account, so this does not stop it from writing there. Checked against
          guardian::protected; the full rule also covers Guardian's own files and drive or UNC paths.
        </p>
      </SecurityCard>
      <SecurityCard title="Not enforced">
        <ul className="plain">
          <li>
            Monitored CLI sessions run unsandboxed under your account; Guardian records and can stop them but does not
            contain them.
          </li>
          <li>There is no network destination broker, spending limit or OS sandbox on Windows or macOS.</li>
          <li>Screening is fixed-rule matching; paraphrased or encoded attempts can pass it.</li>
          <li>Processes Spectra did not start are not controlled.</li>
        </ul>
      </SecurityCard>
    </div>
  );
}

export function SecurityCenter({ repo }: { repo: string }) {
  const section = useCenter((s) => s.section);
  const go = useCenter((s) => s.go);
  const guardian = useGuardianReport(repo);
  const status = guardian_status(guardian.report, guardian.available, guardian.error);
  const feed = useCenter((s) => s.feed);
  const feedError = useCenter((s) => s.error);
  const pending = usePoll<PendingInfo[]>('guardian_pending', undefined, 2000).data ?? [];
  const talksRead = usePoll<TalkInfo[]>('relay_talks', { repoId: repo }, 3000).data;
  const talks = talksRead ?? [];
  const policies = usePoll<Policies>('guardian_policies', undefined, 60000).data;
  // The global emergency stop is separate from the per-worktree report.
  const pause = usePoll<number | null>('agent_pause_state', undefined, 2000);
  const stopped = pause.error ? null : pause.data != null;
  const report = guardian.report;
  const grouped = useShell((s) => s.views);
  const tabs = grouped ? GUARDIAN_GROUPS : SECTIONS.map((s) => ({ label: s, sections: [s] }));
  const current = tabs.findIndex((t) => (t.sections as readonly Section[]).includes(section));
  // A link to a section in a group of two goes to that section, not only to the group.
  const parts = tabs[current].sections;
  useEffect(() => {
    if (grouped && parts.indexOf(section) > 0) document.getElementById('sc-current')?.scrollIntoView({ block: 'start' });
  }, [grouped, parts, section]);
  const on_key = (e: React.KeyboardEvent) => {
    const next =
      e.key === 'ArrowDown' || e.key === 'ArrowRight'
        ? current + 1
        : e.key === 'ArrowUp' || e.key === 'ArrowLeft'
          ? current - 1
          : null;
    if (next === null) return;
    e.preventDefault();
    const i = (next + tabs.length) % tabs.length;
    go(tabs[i].sections[0]);
    document.getElementById(`sc-tab-${i}`)?.focus();
  };
  return (
    <div className={`sc${grouped ? ' sc--grouped' : ''}`}>
      <nav
        className="sc-nav"
        role="tablist"
        aria-label="Guardian sections"
        aria-orientation={grouped ? 'horizontal' : 'vertical'}
        onKeyDown={on_key}
      >
        {tabs.map(({ label, sections }, i) => (
          <button
            key={label}
            id={`sc-tab-${i}`}
            role="tab"
            aria-selected={i === current}
            aria-controls="sc-panel"
            tabIndex={i === current ? 0 : -1}
            className={`sc-tab${i === current ? ' is-active' : ''}`}
            onClick={() => go(sections[0])}
          >
            {label}
            {sections[0] === 'Threats and Incidents' &&
              (report?.incidents.length ?? 0) + talks.filter((t) => t.state === 'held').length > 0 && (
                <span className="sc-badge" aria-label="needs review">
                  ▲
                </span>
              )}
            {sections[0] === 'Authorizations' && pending.length > 0 && <span className="sc-badge">{pending.length}</span>}
          </button>
        ))}
      </nav>
      <div id="sc-panel" role="tabpanel" aria-labelledby={`sc-tab-${current}`} className="sc-panel">
        {parts.map((part) => (
          <section key={part} className="sc-part" id={part === section ? 'sc-current' : undefined} aria-label={part}>
            {parts.length > 1 && <h2 className="sc-part__h">{part}</h2>}
            {part === 'Overview' && (
              <Overview
                report={report}
                status={status}
                pending={pending}
                talks={talks}
                feed={feed}
                rules={policies?.screening.length ?? null}
                org={policies?.organization ?? null}
                stopped={stopped}
              />
            )}
            {part === 'Live Activity' && (
              <Detached panel="security" repoId={repo}>
                <LiveActivity feed={feed} error={feedError} actions={<DetachButton panel="security" repoId={repo} />} />
              </Detached>
            )}
            {part === 'Threats and Incidents' && <Threats report={report} talks={talksRead} feed={feed} repo={repo} />}
            {part === 'Authorizations' && <Authorizations report={report} pending={pending} feed={feed} repo={repo} />}
            {part === 'Agent Monitoring' && (
              <div className="cards cards--wide">
                <SecurityCard title="Managed agents and controls">
                  <GuardianControls key={repo} repo={repo} open />
                </SecurityCard>
                <SecurityCard title="Agent conversations">
                  <Conversations repo={repo} />
                  {!talks.length && (
                    <p className="muted">
                      No conversations yet. Start a pair from Relay under an agent's reply, or a group from Communication
                      (Group).
                    </p>
                  )}
                </SecurityCard>
              </div>
            )}
            {part === 'Audit History' && <AuditHistory />}
            {part === 'Quarantine and Recovery' && (
              <Recovery
                report={report}
                feed={feed}
                repo={repo}
                stopped={stopped}
                carded={grouped && !!report?.incidents.length}
              />
            )}
            {part === 'Security Policies' && <SecurityPolicies />}
          </section>
        ))}
      </div>
    </div>
  );
}
