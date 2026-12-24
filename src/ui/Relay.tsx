import { useEffect, useRef, useState } from 'react';

import { decide, refresh_relay, current_scope, useAgents } from '../state/agents';
import { relay, endpoints, purposes, summary, type Assignment } from '../agents/relay';
import { participant } from '../agents/participants';
import type { Entry } from '../agents/conversation';
import { BUDGETS, talk_summary, type TalkInfo } from '../agents/talks';
import { refresh_guardian, type GuardianReport } from '../state/guardian';
import { MAX_EXCERPT, useAsks } from '../state/asks';
import { useRelayLog } from '../state/relayLog';
import { bridge, type RelayLogEntry } from '../bridge';

const error_text = (error: unknown) =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : 'Native request failed or was cancelled';

async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const api = await import('@tauri-apps/api/core');
  return api.invoke<T>(command, args);
}

const interventions: string[] = [];
export function EmergencyStop() {
  const [epoch, set_epoch] = useState<number | null>(null);
  const [busy, set_busy] = useState(false);
  const [notice, set_notice] = useState('');
  useEffect(() => {
    let live = true;
    // Polled, so every Stop control (sidebar, security center) shows the same state.
    const read = () =>
      void invoke<number | null>('agent_pause_state')
        .then((value) => {
          if (!live) return;
          set_epoch(value);
          if (value === null)
            set_notice((n) => (n === 'Dispatch paused' || n === 'Some interrupts unconfirmed' ? '' : n));
        })
        .catch(() => live && set_notice('Pause status unavailable'));
    read();
    const timer = setInterval(read, 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [busy]);
  async function control(resume: boolean) {
    set_busy(true);
    try {
      if (resume) {
        await invoke('resume_agents', { epoch });
        set_epoch(null);
        set_notice('Dispatch enabled');
        refresh_guardian();
      } else {
        relay.revoke();
        refresh_relay();
        const [ticket, results] = await invoke<[number, [number, boolean][]]>('pause_agents');
        set_epoch(ticket);
        set_notice(results.some(([, ok]) => !ok) ? 'Some interrupts unconfirmed' : 'Dispatch paused');
        refresh_guardian();
        interventions.unshift(
          new Date().toISOString() +
            ' · Stop ' +
            ticket +
            ' · ' +
            (results.map(([id, ok]) => `#${id} signal ${ok ? 'sent' : 'unconfirmed'}`).join(', ') ||
              'No registered runs'),
        );
        refresh_relay();
      }
    } catch (error) {
      set_notice(error_text(error));
    } finally {
      set_busy(false);
    }
  }
  return (
    <>
      <button
        className="btn emergency__stop"
        disabled={busy}
        onClick={() => void control(false)}
        title="Pause dispatch and interrupt managed agents across all worktrees. Changes are not undone."
      >
        Stop all agents
      </button>
      {epoch !== null && (
        <button className="btn emergency__resume" disabled={busy} onClick={() => void control(true)}>
          Resume dispatch
        </button>
      )}
      {notice && <span role="status" title={notice}>{notice}</span>}
    </>
  );
}

export function ForwardForm({ entry, on_error }: { entry: Entry; on_error: (s: string | null) => void }) {
  const [purpose, set_purpose] = useState<(typeof purposes)[number]>(purposes[0]);
  const [reason, set_reason] = useState('');
  const [turns, set_turns] = useState<number>(4);
  const [talking, set_talking] = useState(false);
  const [to, set_to] = useState(() => {
    const state = useAgents.getState();
    const prefix = current_scope().repo + '/' + (entry.speaker === 'codex' ? 'CL' : 'CX') + '-';
    let slot = 1;
    while (slot < 999) {
      const key = prefix + String(slot).padStart(2, '0');
      if (!state.conversations.get(key)?.runs.size && !state.drafts.get(key)) break;
      slot++;
    }
    return slot;
  });
  if (entry.speaker === 'human') return null;
  const from = entry.speaker;
  const target = from === 'codex' ? 'claude-code' : 'codex';
  return (
    <details style={{ gridColumn: '2' }}>
      <summary>Relay</summary>
      <label>
        New {target} slot{' '}
        <input type="number" min="1" max="999" value={to} onChange={(e) => set_to(e.target.valueAsNumber)} />
      </label>
      <select
        aria-label="Assignment type"
        value={purpose}
        onChange={(e) => set_purpose(purposes[e.target.selectedIndex])}
      >
        {purposes.map((p) => (
          <option key={p}>{p}</option>
        ))}
      </select>
      <input
        aria-label="Developer objective"
        placeholder="Why is this needed?"
        maxLength={160}
        value={reason}
        onChange={(e) => set_reason(e.target.value)}
      />
      <button
        className="btn"
        onClick={() => {
          try {
            const state = useAgents.getState();
            relay.propose(current_scope(), from, state.slot, entry, to, purpose, reason);
            on_error(null);
            refresh_relay();
          } catch (error) {
            on_error(error_text(error));
          }
        }}
      >
        Preview request
      </button>
      <p className="relay__talk">
        Or let them talk: Spectra carries replies both ways without asking for each one, starting from this run&apos;s
        final reply. Guardian screens every message.{' '}
        <label>
          Turns{' '}
          <select value={turns} onChange={(e) => set_turns(Number(e.target.value))}>
            {BUDGETS.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>{' '}
        <button
          className="btn"
          disabled={talking || entry.runId === null}
          onClick={() => {
            set_talking(true);
            on_error(null);
            invoke<number>('relay_talk_open', {
              repoId: current_scope().repo,
              request: { sourceRun: entry.runId, toSlot: to, purpose, objective: reason.trim(), turns },
            })
              .then(() => refresh_relay())
              .catch((error) => on_error(error_text(error)))
              .finally(() => set_talking(false));
          }}
        >
          Let them talk…
        </button>
      </p>
    </details>
  );
}

export function Conversations({ repo }: { repo: string }) {
  const [talks, set_talks] = useState<TalkInfo[]>([]);
  const [error, set_error] = useState('');
  useEffect(() => {
    let live = true;
    const read = () =>
      invoke<TalkInfo[]>('relay_talks', { repoId: repo })
        .then((t) => live && set_talks(t))
        .catch((e) => live && set_error(error_text(e)));
    void read();
    const timer = setInterval(() => void read(), 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [repo]);
  if (!talks.length) return null;
  return (
    <details open={talks.some((t) => t.state !== 'ended')}>
      <summary>
        Agent conversations ({talks.length}
        {talks.some((t) => t.state === 'held') ? ' · held for review' : ''})
      </summary>
      {error && <p role="alert">{error}</p>}
      {talks.map((t) => (
        <article key={t.id} className={`talk talk--${t.state}`} aria-label={`Conversation ${t.id}`}>
          <dl className="talk__summary">
            {talk_summary(t).map(([q, a]) => (
              <div key={q}>
                <dt>{q}</dt>
                <dd>{a}</dd>
              </div>
            ))}
          </dl>
          {t.held.length > 0 && (
            <p role="alert">
              Held, not delivered: {t.held.map((f) => `${f.rule} (${f.severity}, matched “${f.evidence}”)`).join('; ')}.
              Read the reply in the sender&apos;s transcript before acting on it.
            </p>
          )}
          <details>
            <summary>Turns ({t.log.length})</summary>
            <ol>
              {t.log.map((l) => (
                <li key={l.run}>
                  Run #{l.run} · {l.from} to {l.to}
                  {l.findings.map((f) => (
                    <span key={f.rule} className={`talk__finding talk__finding--${f.severity}`}>
                      {' '}
                      · {f.severity}: {f.rule} (“{f.evidence}”)
                    </span>
                  ))}
                </li>
              ))}
            </ol>
            <p>Full messages are in each agent&apos;s transcript.</p>
          </details>
          {t.state === 'active' && (
            <button
              className="btn"
              onClick={() =>
                void invoke('relay_talk_stop', { repoId: repo, talk: t.id })
                  .then(() => invoke<TalkInfo[]>('relay_talks', { repoId: repo }).then(set_talks))
                  .catch((e) => set_error(error_text(e)))
              }
            >
              Stop conversation
            </button>
          )}
        </article>
      ))}
    </details>
  );
}

function RecordCard({ record: a, show }: { record: Assignment; show: (s: string) => void }) {
  const store = useAgents.getState();
  const [source, dest] = endpoints(a);
  const origin = store.conversation(source),
    recipient = store.conversation(dest);
  const status = a.run === undefined ? undefined : recipient.runs.get(a.run)?.status;
  const entries = [
    ...origin.entries.filter((e) => e.runId === a.message.runId),
    ...recipient.entries.filter((e) => e.runId === a.run),
  ];
  const act = (approve: boolean) =>
    void decide(a, approve).catch((error) => {
      if (!a.failure) a.failure = error_text(error);
      refresh_relay();
    });
  return (
    <article>
      <strong>
        {participant(a.from, a.slot)} → {participant(a.target, a.destination)} · {a.purpose} · {a.status} {status}
      </strong>
      {summary(a, status).map(([q, text]) => (
        <div key={q}>
          <b>{q}? </b>
          {text}
        </div>
      ))}
      <details>
        <summary>Technical details</summary>
        <p>
          Assignment {a.id} · {new Date(a.at).toISOString()} · local developer decision{' '}
          {a.decided ? new Date(a.decided).toISOString() : 'pending'}
        </p>
        <p>
          {source} #{a.message.runId} message {a.message.id} at {new Date(a.message.at).toISOString()} → {dest} #
          {a.run ?? 'unconfirmed'}
        </p>
        <p>
          {a.root} · {a.branch ?? 'branch unavailable'} · {a.head ?? 'HEAD unavailable'}
        </p>
        <details>
          <summary>Conversation · retained turns</summary>
          {entries
            .filter((e) => e.kind === 'prompt' || e.kind === 'message')
            .map((e) => (
              <p key={e.runId + '-' + e.id}>
                #{e.runId}/{e.id} {e.speaker} · {e.text}
              </p>
            ))}
        </details>
        <details>
          <summary>Execution evidence · provider reports</summary>
          {entries
            .filter((e) => e.kind !== 'prompt' && e.kind !== 'message')
            .map((e) => (
              <p key={e.runId + '-' + e.id}>
                #{e.runId}/{e.id} · {e.at} · {e.text}{' '}
                {e.path && (
                  <button className="btn" onClick={() => show(e.path!)}>
                    Locate {e.path}
                  </button>
                )}
              </p>
            ))}
        </details>
      </details>
      {a.status === 'pending' && (
        <>
          <p>
            {a.root} · {a.branch ?? 'branch unavailable'} · Review the entire outgoing prompt for secrets or unsafe
            instructions. Provider permissions and charges apply. One fresh turn, no automatic forwarding.
          </p>
          <pre className="entry__text">{a.prompt}</pre>
          <button className="btn" onClick={() => act(true)}>
            Approve once
          </button>
          <button className="btn" onClick={() => act(false)}>
            Deny
          </button>
        </>
      )}
      {a.run !== undefined && (
        <button className="btn" onClick={() => store.open_session(a.target, a.destination)}>
          Open recipient
        </button>
      )}
      {a.failure && <p role="alert">{a.failure}</p>}
    </article>
  );
}
function SavedRelay({ repo, current }: { repo: string; current: ReadonlySet<string> }) {
  const saved = useRelayLog((s) => s.saved);
  const error = useRelayLog((s) => s.error);
  const load = useRelayLog((s) => s.load);
  const clear = useRelayLog((s) => s.clear);
  const unreadable = useRelayLog((s) => s.unreadable);
  const written = useRelayLog((s) => s.written);
  useEffect(() => {
    void load(repo);
  }, [repo, load]);
  if (!bridge.canSaveRelayLog) return null;
  // Requests from this launch are listed above with their full record.
  const earlier = saved.filter((e) => !current.has(e.id));
  const line = (e: RelayLogEntry) =>
    `${new Date(e.at).toLocaleString()} · ${participant(e.from, e.slot)} to ${participant(e.target, e.destination)} · ${e.purpose} · ${e.status}`;
  return (
    <section className="relay-saved" aria-label="Earlier Relay decisions">
      <h4>Earlier launches · saved on this device · read only ({earlier.length})</h4>
      <p className="muted">
        Decisions only: the quoted response and the prompt are never saved, so these cannot be sent again.
      </p>
      {error && <p role="alert">{error}</p>}
      <ul>
        {earlier.map((e) => (
          <li key={e.id}>
            <span>{line(e)}</span>
            <span className="muted"> · {e.reason}</span>
            {e.failure && <span className="muted"> · {e.failure}</span>}
          </li>
        ))}
      </ul>
      {/* Also offered when the file cannot be read: otherwise nothing could be saved again. */}
      {(saved.length > 0 || unreadable || written) && (
        <button className="btn btn--ghost" onClick={() => void clear()}>
          Delete saved Relay history…
        </button>
      )}
    </section>
  );
}

export function MissionControl({
  repo,
  show,
  withGuardian = true,
}: {
  repo: string;
  show: (s: string) => void;
  withGuardian?: boolean;
}) {
  const records = relay.records.filter((a) => a.repo === repo);
  const [limit, set_limit] = useState(relay.limit);
  const pending = records.filter((a) => a.status === 'pending');
  const latest = records[0];
  return (
    <div className="mission">
      {withGuardian && <GuardianControls key={repo} repo={repo} />}
      <Conversations repo={repo} />
      {pending.map((a) => (
        <RecordCard key={a.id} record={a} show={show} />
      ))}
      {latest && latest.status !== 'pending' && (
        <div role="status">
          Latest Relay · {latest.status} {latest.failure}{' '}
          {latest.run !== undefined && (
            <button className="btn" onClick={() => useAgents.getState().open_session(latest.target, latest.destination)}>
              Open {participant(latest.target, latest.destination)}
            </button>
          )}
        </div>
      )}
      <details>
        <summary>Mission Control · Relay history ({records.length})</summary>
        <p>
          Supervised dispatch only. CLI tools can still write or run commands under provider settings. Stop all pauses
          new dispatch across worktrees. It cannot undo changes.
        </p>
        <label>
          Relay attempts across all worktrees this session{' '}
          <select
            value={limit}
            onChange={(e) => {
              relay.limit = Number(e.target.value);
              set_limit(relay.limit);
              relay.revoke();
              refresh_relay();
            }}
          >
            {[0, 1, 2, 4, 8, 16].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <p>Review the destination provider settings separately. A report request cannot restrict CLI tools.</p>
        {interventions.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {records
          .filter((a) => a.status !== 'pending')
          .map((a) => (
            <details key={a.id}>
              <summary>
                {a.purpose} · {a.status} · {new Date(a.at).toLocaleTimeString()}
              </summary>
              <RecordCard record={a} show={show} />
            </details>
          ))}
        <SavedRelay repo={repo} current={new Set(records.map((a) => a.id))} />
      </details>
    </div>
  );
}

export function GuardianControls({ repo, open = false }: { repo: string; open?: boolean }) {
  const [report, set_report] = useState<GuardianReport>();
  const [error, set_error] = useState('');
  const [busy, set_busy] = useState(false);
  // The limit chosen but not yet applied; until then the selector shows the ceiling in force.
  const [choice, set_choice] = useState<number | null>(null);
  const capacity = choice ?? report?.capacity ?? 1;
  // Re-read as soon as a run starts or ends (a stop, Stop all agents), not only on the timer.
  const running = useAgents((s) => [...s.conversations.values()].reduce((n, c) => n + c.running().length, 0));
  useEffect(() => {
    let live = true;
    async function refresh() {
      try {
        const snapshot = await invoke<GuardianReport>('guardian_control', {
          repoId: repo,
          action: 'status',
          epoch: 0,
          capacity: 1,
        });
        if (live) set_report(snapshot);
      } catch (e) {
        if (live) set_error(error_text(e));
      }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [repo, running]);
  async function act(action: string) {
    set_error('');
    set_busy(true);
    try {
      if (action === 'pause') {
        relay.revoke();
        refresh_relay();
      }
      const next = await invoke<GuardianReport>('guardian_control', {
        repoId: repo,
        action,
        capacity,
        epoch: report?.epoch ?? 0,
      });
      set_report(next);
      if (action === 'capacity' && next.capacity === capacity) set_choice(null);
      // The page headline and sidebar chip poll separately; bring them up to date now.
      refresh_guardian();
    } catch (e) {
      set_error(error_text(e));
    } finally {
      set_busy(false);
    }
  }
  return (
    <>
      <details open={open}>
        <summary>
          Agent Guardian ·{' '}
          {report
            ? report.paused
              ? 'Worktree paused'
              : report.monitored
                ? 'Monitor only · unsandboxed'
                : 'Offline CLI · Linux'
            : 'Checking'}{' '}
          {report?.incidents.length ? ` · ${report.incidents.length} quarantined` : ''}
        </summary>
        <p>
          Offline launches have no provider network, host worktree or home access. Most signed-in CLIs require monitored
          mode. That mode can expose data, run tools and incur costs under your account.
        </p>
        <button className="btn" onClick={() => void act('pause')}>
          Stop this worktree
        </button>
        {report && (
          <>
            <button
              className="btn"
              disabled={busy || !!report.active.length || (!report.paused && !report.incidents.length)}
              onClick={() => void act('release')}
            >
              Review and release holds
            </button>
            <button
              className="btn"
              disabled={busy || !!report.active.length}
              onClick={() => void act(report.monitored ? 'offline' : 'monitored')}
            >
              {report.monitored ? 'Require offline' : 'Review monitored mode'}
            </button>
            <p>
              {report.active.length} running here · global ceiling {report.capacity} · {report.relayUsed}/8 native Relay
              uses · 15 min per run · 8 MiB stdout · 2 MiB stderr
            </p>
            {report.grants && report.grants.length > 0 && (
              <p>
                Approved for this session:{' '}
                {report.grants.map((g) => `${g.operation}${g.exact ? ' (exact)' : ''}`).join(', ')}{' '}
                <button className="btn" disabled={busy} onClick={() => void act('revoke-grants')}>
                  Ask every time again
                </button>
              </p>
            )}
            <label>
              Global limit{' '}
              <select value={capacity} onChange={(e) => set_choice(Number(e.target.value))}>
                {[1, 2, 3, 6].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <button className="btn" disabled={busy} onClick={() => void act('capacity')}>
              Review capacity
            </button>
            <p>
              Controlled tasks · opt-in Docker isolation. Choose an agent and open a saved Python file with unittest.
              Use Controlled task in the editor. Each assignment gets one worktree, 768 MiB, one CPU and six paid calls
              at most. Review the resulting draft before saving.
            </p>
            <ExcerptReview repo={repo} disabled={busy || report.paused || report.monitored} linked={open} />
            {report.active.map(([id, a]) => (
              <p key={id}>
                Run #{id} · {a.session.provider} slot {a.session.slot} ·{' '}
                {a.parent === null ? 'Direct' : `Relay from #${a.parent}`}
                <button
                  className="btn"
                  onClick={() =>
                    void invoke<boolean>('stop_agent_run', { runId: id })
                      .then((sent) => set_error(sent ? 'Stop requested. Verify exit in receipts.' : 'Stop unconfirmed.'))
                      .catch((e) => set_error(error_text(e)))
                  }
                >
                  Stop #{id}
                </button>
              </p>
            ))}
            {report.incidents.map(([s, why]) => (
              <p role="alert" key={s.provider + s.slot}>
                {s.provider} slot {s.slot} · {why}
              </p>
            ))}
            <details>
              <summary>Local audit · latest receipts across worktrees</summary>
              {report.audit.map((line, index) => (
                <p key={index}>{line}</p>
              ))}
            </details>
          </>
        )}
      </details>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

/** `linked`: links to the review lead here. The agent console has a second, folded copy, which must not take them. */
function ExcerptReview({ repo, disabled, linked }: { repo: string; disabled: boolean; linked: boolean }) {
  const [excerpt, set_excerpt] = useState('');
  const box = useRef<HTMLDetailsElement>(null);
  const asked = useAsks((s) => s.excerpt);
  const [waiting, set_waiting] = useState(false);
  useEffect(() => {
    // An answer still to come is about the excerpt that was sent: the next one waits for it.
    if (!linked || waiting || asked === null || !box.current) return;
    useAsks.setState({ excerpt: null });
    // What was typed here stays, unless a selection was sent.
    if (asked) {
      set_excerpt(asked);
      set_answer('');
    }
    box.current.open = true;
    box.current.scrollIntoView({ block: 'nearest' });
    box.current.querySelector('textarea')?.focus({ preventScroll: true });
  }, [asked, linked, waiting]);
  const [provider, set_provider] = useState('openai');
  const [answer, set_answer] = useState('');
  const [error, set_error] = useState('');
  async function request() {
    set_waiting(true);
    set_answer('');
    set_error('');
    try {
      set_answer(await invoke<string>('controlled_review', { repoId: repo, provider, excerpt }));
    } catch (e) {
      set_error(error_text(e));
    } finally {
      set_waiting(false);
    }
  }
  return (
    <details ref={box}>
      <summary>Cloud excerpt review · no execution</summary>
      <p>
        Opt-in only. Turn off monitored mode first. One paid request with native confirmation and a separate API key
        file. No tools, file access or Relay. 90 seconds · 1024 output tokens · live access unverified.
      </p>
      <label>
        Destination{' '}
        <select
          value={provider}
          disabled={waiting}
          onChange={(e) => {
            set_provider(e.target.value);
            set_answer('');
          }}
        >
          <option value="openai">OpenAI Responses</option>
          <option value="anthropic">Anthropic Messages</option>
        </select>
      </label>
      <label>
        Cleared excerpt · ASCII only
        <textarea
          maxLength={MAX_EXCERPT}
          disabled={waiting}
          value={excerpt}
          onChange={(e) => {
            set_excerpt(e.target.value);
            set_answer('');
          }}
        />
      </label>
      <button className="btn" disabled={disabled || waiting || !excerpt.trim()} onClick={() => void request()}>
        Review sharing request
      </button>
      {waiting && <p role="status">Awaiting approval or provider response…</p>}
      {error && <p role="alert">{error}</p>}
      {answer && (
        <div>
          <strong>Untrusted recommendation</strong>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{answer}</pre>
        </div>
      )}
    </details>
  );
}
