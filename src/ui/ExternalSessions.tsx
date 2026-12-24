import { useCallback, useEffect, useState } from 'react';
import { bridge, type ObservePlan, type ObserveStatus, type ObserveTarget, type ObserveTargetState } from '../bridge';
import { AGENT_NAME } from '../agents/conversation';
import { useObserved } from '../state/observed';
import { useSpectra } from '../state/store';

const SCOPE: Record<ObserveTarget, string> = {
  'claude-user': 'Every Claude Code session on this computer',
  'claude-project':
    'Claude Code sessions in this repository only. A personal file: Spectra does not change .gitignore, so keep it out of commits',
  'codex-user': 'Every Codex session on this computer',
};

const STATE: Record<ObserveTargetState['state'], { label: string; tone: string }> = {
  absent: { label: 'Not installed', tone: 'muted' },
  installed: { label: 'Installed', tone: 'tone-ok' },
  outdated: {
    label: 'Needs update (another Spectra path or missing events)',
    tone: 'tone-warning',
  },
  unreadable: { label: 'Cannot be changed', tone: 'tone-warning' },
};

const SESSION_STATE: Record<string, string> = {
  idle: 'Idle',
  working: 'Working',
  waiting: 'Waiting in the agent',
  ended: 'Ended',
};

/** A line diff for reviewing a settings change (small files only). */
export function line_diff(before: string, after: string): { sign: ' ' | '+' | '-'; text: string }[] {
  const a = before === '' ? [] : before.replace(/\n$/, '').split('\n');
  const b = after === '' ? [] : after.replace(/\n$/, '').split('\n');
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: { sign: ' ' | '+' | '-'; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      out.push({ sign: ' ', text: a[i++] });
      j++;
    } else if (i < n && (j >= m || lcs[i + 1][j] >= lcs[i][j + 1])) out.push({ sign: '-', text: a[i++] });
    else out.push({ sign: '+', text: b[j++] });
  }
  return out;
}

function format_age(ms: number) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(ms).toLocaleTimeString();
}

/** Agent Connections: observing Claude Code and Codex sessions started outside Spectra. */
export function ExternalSessions({ repoId }: { repoId: string }) {
  const version = useObserved((s) => s.version);
  const activeRepo = useSpectra((s) => s.repoId);
  const [targets, set_targets] = useState<ObserveTargetState[]>([]);
  const [status, set_status] = useState<ObserveStatus | null>(null);
  const [plan, set_plan] = useState<ObservePlan | null>(null);
  const [busy, set_busy] = useState(false);
  const [message, set_message] = useState<{ tone: string; text: string } | null>(null);

  const reload = useCallback(() => {
    bridge
      .observe_targets(repoId)
      .then(set_targets)
      .catch((e: unknown) => set_message({ tone: 'tone-error', text: String(e) }));
  }, [repoId]);
  useEffect(reload, [reload]);
  useEffect(() => {
    void bridge.observe_status().then(set_status);
  }, [version]);

  const review = (target: ObserveTarget, install: boolean) => {
    set_message(null);
    bridge
      .observe_plan(repoId, target, install)
      .then(set_plan)
      .catch((e: unknown) => set_message({ tone: 'tone-error', text: String(e) }));
  };
  const write = () => {
    if (!plan) return;
    set_busy(true);
    bridge
      .observe_apply(repoId, plan.target, plan.install, plan.fingerprint)
      .then((s) => {
        set_plan(null);
        set_message({
          tone: 'tone-ok',
          text: plan.install
            ? `Hooks written to ${s.path}. ${
                s.agent === 'codex'
                  ? 'Codex asks you to review new hooks (in its /hooks menu) before it runs them.'
                  : 'Sessions that start from now on are observed.'
              }`
            : `Spectra's hooks were removed from ${s.path}.`,
        });
        reload();
      })
      .catch((e: unknown) => {
        // A stale or refused review is closed, so any retry starts from a fresh one.
        set_plan(null);
        const reason = String(e);
        set_message({
          tone: 'tone-warning',
          text:
            reason === 'Cancelled'
              ? 'Guardian did not approve it (denied, or its dialog could not open). Nothing was written.'
              : `Nothing was written: ${reason}`,
        });
        reload();
      })
      .finally(() => set_busy(false));
  };

  const sessions = status?.sessions ?? [];
  return (
    <section className="ext" aria-labelledby="ext-title">
      <h2 id="ext-title" className="ext__title">
        Sessions started outside Spectra
      </h2>
      <p className="ext__lead">
        Observation only. With Spectra's hooks installed, Claude Code and Codex report session, prompt, tool and file
        events to Spectra while it runs. Spectra shows them here and on the map; it cannot pause, stop or restrict these
        sessions, and Guardian does not control them. Their permissions stay with the agent. Prompts, tool inputs and
        output are not kept, and transcripts are not read.
      </p>
      {status && !status.listening && (
        <p className="tone-warning">Spectra could not start its local listener, so nothing can be observed.</p>
      )}
      <table className="ext__table">
        <caption className="visually-hidden">Observation hooks</caption>
        <thead>
          <tr>
            <th scope="col">Agent</th>
            <th scope="col">Settings file</th>
            <th scope="col">Covers</th>
            <th scope="col">Status</th>
            <th scope="col">
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {targets.map((t) => (
            <tr key={t.target}>
              <td>
                <span className={`who who--${t.agent}`}>{AGENT_NAME[t.agent]}</span>
              </td>
              <td>
                <code>{t.path}</code>
              </td>
              <td>{SCOPE[t.target]}</td>
              <td className={STATE[t.state].tone}>
                {STATE[t.state].label}
                {t.detail && <div className="muted">{t.detail}</div>}
              </td>
              <td className="ext__actions">
                {t.state !== 'unreadable' && t.state !== 'installed' && (
                  <button className="btn" onClick={() => review(t.target, true)} disabled={busy}>
                    {t.state === 'outdated' ? 'Review update' : 'Review install'}
                  </button>
                )}
                {(t.state === 'installed' || t.state === 'outdated') && (
                  <button className="btn" onClick={() => review(t.target, false)} disabled={busy}>
                    Review removal
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {message && (
        <p className={message.tone} role="status">
          {message.text}
        </p>
      )}
      {plan && (
        <div className="ext__plan" role="region" aria-label="Review the change">
          <h3 className="conn-sub">
            {plan.install ? 'Add' : 'Remove'} Spectra's hooks in <code>{plan.path}</code>
          </h3>
          {plan.changes && (
            <p>
              {plan.install
                ? plan.oursBefore === 0
                  ? `Adds ${plan.oursAfter} Spectra hook entries.`
                  : `Replaces ${plan.oursBefore} Spectra hook entries with ${plan.oursAfter}.`
                : `Removes ${plan.oursBefore} Spectra hook entries.`}{' '}
              {plan.before === ''
                ? 'The file does not exist yet and is created.'
                : plan.reformatted
                  ? 'The file is written back with standard two-space indentation, so lines whose content does not change may also show as changed.'
                  : 'Nothing else in the file changes.'}
            </p>
          )}
          {plan.changes ? (
            <pre className="ext__diff" tabIndex={0}>
              {line_diff(plan.before, plan.after).map((l, i) => (
                <div key={i} className={l.sign === '+' ? 'ext__add' : l.sign === '-' ? 'ext__del' : undefined}>
                  {l.sign} {l.text}
                </div>
              ))}
            </pre>
          ) : (
            <p className="muted">This file already matches; nothing would change.</p>
          )}
          <p className="muted">
            Only entries running Spectra's relay are added or removed; your other settings and hooks stay as they are.
            Guardian asks before anything is written, and nothing is written if the file changes after this review.
          </p>
          <p className="conn-bar">
            {plan.changes && (
              <button className="btn btn--primary" onClick={write} disabled={busy}>
                {busy ? 'Waiting for Guardian…' : 'Write this change…'}
              </button>
            )}
            <button className="btn" onClick={() => set_plan(null)} disabled={busy}>
              Cancel
            </button>
          </p>
        </div>
      )}
      <h3 className="conn-sub">Observed sessions</h3>
      {sessions.length === 0 ? (
        <p className="muted">
          None reported since Spectra started. Sessions that started before the hooks were installed are not shown.
        </p>
      ) : (
        <ul className="ext__sessions">
          {sessions.map((s) => (
            <li key={`${s.agent}/${s.sessionId}`} className="ext__session">
              <span className={`who who--${s.agent}`}>{AGENT_NAME[s.agent]}</span>
              <span className="ext__badge">Observed · not controlled</span>
              <code className="muted" title={s.sessionId}>
                {s.sessionId.slice(0, 8)}
              </code>
              <span>{SESSION_STATE[s.state]}</span>
              <span className="ext__last">{s.last}</span>
              <span className="muted">
                {s.repoId === null
                  ? 'Not in an open repository'
                  : s.repoId === activeRepo
                    ? 'This repository'
                    : 'Another open repository'}{' '}
                · {s.tools} tools · {s.files} files · {format_age(s.lastAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {status && status.refused > 0 && (
        <p className="muted">{status.refused} local connections were refused (wrong token or malformed).</p>
      )}
    </section>
  );
}
