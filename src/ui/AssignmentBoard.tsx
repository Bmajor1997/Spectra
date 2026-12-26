/**
 * Assignment Board (master brief §19) in Mission Control. Everything shown is
 * read from the native board (src-tauri/src/assignments.rs); every change is
 * decided there, and anything that widens what agents may do is confirmed in
 * Guardian's window. Status follows what you mark and what runs actually did:
 * an agent's own report of success is never shown as verification.
 */
import { RaiseLimit } from './RaiseLimit';
import { useBoard } from './useBoard';
import { useEffect, useState } from 'react';
import {
  COLUMNS,
  LEVEL_LABEL,
  level_facts,
  PRIORITY,
  actions,
  in_column,
  session_label,
  parse_participants,
  parse_scope,
  progress,
  runnable,
  verification,
  did_work,
  type Action,
  type Card,
  type Draft,
  type Level,
  type LevelInfo,
  type Priority,
  type Role,
} from '../agents/assignments';
import { run_started, current_scope as currentScope, useAgents } from '../state/agents';

async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const api = await import('@tauri-apps/api/core');
  return api.invoke<T>(command, args);
}
const error_text = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : 'Native request failed');
const format_time = (ms: number) => new Date(ms).toLocaleString();

/** The levels and their rules, from the native side (they do not change while Spectra runs). */
function useLevels() {
  const [levels, set_levels] = useState<LevelInfo[]>([]);
  useEffect(() => {
    let live = true;
    void invoke<LevelInfo[]>('assignment_levels')
      .then((l) => live && set_levels(l))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return levels;
}

function LevelRules({ info }: { info: LevelInfo }) {
  const f = level_facts(info);
  return (
    <>
      <span className="ab-level__rule">
        <strong>Execution:</strong> {f.execution}
      </span>
      <span className="ab-level__rule">
        <strong>Communication:</strong> {f.communication}
      </span>
    </>
  );
}

interface FormState {
  title: string;
  objective: string;
  participants: string;
  scope: string;
  level: Level;
  dependsOn: number[];
  priority: Priority;
}
const blank: FormState = {
  title: '',
  objective: '',
  participants: '',
  scope: '.',
  level: 'supervised',
  dependsOn: [],
  priority: 'normal',
};
const from_card = (c: Card): FormState => ({
  title: c.title,
  objective: c.objective,
  participants: c.participants.map(session_label).join(', '),
  scope: c.scope.join('\n'),
  level: c.level,
  dependsOn: c.dependsOn,
  priority: c.priority,
});

function AssignmentForm({
  repo,
  items,
  editing,
  done,
}: {
  repo: string;
  items: Card[];
  editing?: Card;
  done: () => void;
}) {
  const [f, set_f] = useState<FormState>(editing ? from_card(editing) : blank);
  const levels = useLevels();
  const [error, set_error] = useState('');
  const [busy, set_busy] = useState(false);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => set_f((o) => ({ ...o, [k]: v }));
  const submit = () => {
    const participants = parse_participants(f.participants);
    const scope = parse_scope(f.scope);
    if (typeof participants === 'string') return set_error(participants);
    if (typeof scope === 'string') return set_error(scope);
    if (!f.title.trim() || !f.objective.trim()) return set_error('A title and an objective are required.');
    const draft: Draft = { ...f, participants, scope };
    set_busy(true);
    set_error('');
    const call = editing
      ? invoke('assignment_update', { repoId: repo, id: editing.id, draft })
      : invoke('assignment_create', { repoId: repo, draft });
    void call
      .then(done)
      .catch((e) => set_error(error_text(e)))
      .finally(() => set_busy(false));
  };
  const others = items.filter((c) => c.id !== editing?.id && c.status !== 'cancelled');
  return (
    <form
      className="ab-form"
      aria-label={editing ? `Edit assignment ${editing.id}` : 'New assignment'}
      onSubmit={(e) => (e.preventDefault(), submit())}
    >
      <label>
        Title
        <input value={f.title} maxLength={120} onChange={(e) => set('title', e.target.value)} required />
      </label>
      <label>
        Objective
        <textarea
          value={f.objective}
          maxLength={4000}
          rows={4}
          onChange={(e) => set('objective', e.target.value)}
          required
        />
      </label>
      <label>
        Participating sessions <span className="muted">(CX-01 for Codex, CL-01 for Claude Code)</span>
        <input
          value={f.participants}
          onChange={(e) => set('participants', e.target.value)}
          placeholder="CX-01, CL-01"
        />
      </label>
      <label>
        Paths in scope <span className="muted">(one per line; . is the whole repository)</span>
        <textarea value={f.scope} rows={3} onChange={(e) => set('scope', e.target.value)} />
      </label>
      <div className="ab-form__row">
        <label>
          Priority
          <select value={f.priority} onChange={(e) => set('priority', e.target.value as Priority)}>
            {(Object.keys(PRIORITY) as Priority[]).map((p) => (
              <option key={p} value={p}>
                {PRIORITY[p].label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className="ab-levels">
        <legend>Autonomy level</legend>
        {levels.map((l) => (
          <label key={l.level} className={`ab-level${l.unavailable ? ' is-disabled' : ''}`}>
            <input
              type="radio"
              name="level"
              value={l.level}
              checked={f.level === l.level}
              disabled={l.unavailable !== null}
              onChange={() => set('level', l.level)}
            />
            <span className="ab-level__body">
              <span className="ab-level__name">
                {LEVEL_LABEL[l.level]}
                {l.unavailable && l.supported && <span className="muted"> · unavailable: {l.unavailable}</span>}
              </span>
              {l.supported ? <LevelRules info={l} /> : <span className="muted">{l.summary}</span>}
            </span>
          </label>
        ))}
      </fieldset>
      {others.length > 0 && (
        <fieldset>
          <legend>Depends on</legend>
          {others.map((c) => (
            <label key={c.id} className="ab-check">
              <input
                type="checkbox"
                checked={f.dependsOn.includes(c.id)}
                onChange={(e) =>
                  set('dependsOn', e.target.checked ? [...f.dependsOn, c.id] : f.dependsOn.filter((d) => d !== c.id))
                }
              />
              #{c.id} {c.title}
            </label>
          ))}
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
      <p className="muted">
        {editing
          ? 'Adding sessions, widening the scope, raising the autonomy level or changing the objective is confirmed in Guardian’s window.'
          : 'Guardian asks you to confirm the assignment. Nothing runs until you start a run, and each run is approved separately.'}
      </p>
      <div className="ab-actions">
        <button className="btn btn--primary" type="submit" disabled={busy}>
          {editing ? 'Save changes' : 'Create assignment'}
        </button>
        <button className="btn" type="button" onClick={done} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function RunForm({ repo, card, role, done }: { repo: string; card: Card; role: Role; done: () => void }) {
  const choices = role === 'work' ? card.participants : [];
  const [who, set_who] = useState(choices[0] ? session_label(choices[0]) : '');
  const [instructions, set_instructions] = useState('');
  const [edits, set_edits] = useState(false);
  const [error, set_error] = useState('');
  const [busy, set_busy] = useState(false);
  const why = runnable(card, role);
  const start = () => {
    const parsed = parse_participants(who);
    if (typeof parsed === 'string') return set_error(parsed);
    const [p] = parsed;
    if (role === 'verify' && did_work(card, p))
      return set_error('Independent verification needs a session that did not do the work.');
    let revision: [string | null, string | null];
    try {
      const s = currentScope();
      revision = [s.branch, s.head];
    } catch (e) {
      return set_error(error_text(e));
    }
    set_busy(true);
    set_error('');
    void invoke<{ runId: number; prompt: string }>('assignment_run', {
      repoId: repo,
      request: {
        id: card.id,
        agent: p.provider,
        slot: p.slot,
        role,
        instructions,
        mayEdit: role === 'work' && card.level !== 'observer' && edits,
        revision,
      },
    })
      .then(({ runId, prompt }) => {
        run_started(
          repo,
          p.provider,
          p.slot,
          runId,
          prompt,
          `Assignment ${card.id} · ${role === 'verify' ? 'verification' : 'work'}`,
        );
        done();
      })
      .catch((e) => set_error(error_text(e)))
      .finally(() => set_busy(false));
  };
  if (why) return <p className="muted">{why}</p>;
  return (
    <form
      className="ab-form"
      aria-label={role === 'work' ? 'Start work' : 'Request verification'}
      onSubmit={(e) => (e.preventDefault(), start())}
    >
      <label>
        Session
        {role === 'work' ? (
          <select value={who} onChange={(e) => set_who(e.target.value)}>
            {choices.map((p) => (
              <option key={session_label(p)}>{session_label(p)}</option>
            ))}
          </select>
        ) : (
          <input
            value={who}
            onChange={(e) => set_who(e.target.value)}
            placeholder="A session that did not do the work, e.g. CL-02"
          />
        )}
      </label>
      <label>
        Instructions <span className="muted">(optional; added after the objective)</span>
        <textarea value={instructions} rows={3} onChange={(e) => set_instructions(e.target.value)} />
      </label>
      {role === 'work' && card.level !== 'observer' && (
        <label className="field">
          <input type="checkbox" checked={edits} onChange={(e) => set_edits(e.target.checked)} /> May edit files
          <span className="muted"> (this run only; Guardian shows it)</span>
        </label>
      )}
      <p className="muted">
        {role === 'work'
          ? 'Spectra builds the prompt from the assignment. Guardian shows it before anything is sent.'
          : 'The reviewer is told to review only. Its run succeeding means the CLI finished, not that the work is right: read its report before accepting.'}
      </p>
      {error && (
        <p role="alert">
          {error} <RaiseLimit repo={repo} message={error} on_raised={() => set_error('')} on_error={set_error} />
        </p>
      )}
      <div className="ab-actions">
        <button className="btn btn--primary" type="submit" disabled={busy}>
          {role === 'work' ? 'Start work run' : 'Request verification'}
        </button>
        <button className="btn" type="button" onClick={done} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function AssignmentDetails({ repo, card, items, launch }: { repo: string; card: Card; items: Card[]; launch: number }) {
  const [panel, set_panel] = useState<'' | 'edit' | Role>('');
  const [confirmCancel, set_confirm_cancel] = useState(false);
  const [error, set_error] = useState('');
  const open = useAgents((s) => s.open_session);
  const info = useLevels().find((l) => l.level === card.level);
  const p = progress(card);
  const act = (action: Action) =>
    void invoke('assignment_transition', {
      repoId: repo,
      id: card.id,
      action,
    }).catch((e) => set_error(error_text(e)));
  const v = verification(card);
  return (
    <section className="ab-details" aria-label={`Assignment ${card.id} details`}>
      <header className="ab-details__head">
        <h3>
          #{card.id} {card.title}
        </h3>
        <span className="muted">
          {COLUMNS.find((c) => c.id === card.column)?.label} · created by {card.owner} {format_time(card.createdMs)}
        </span>
      </header>
      <dl className="sc-facts">
        <div className="sc-fact">
          <dt>Objective</dt>
          <dd className="ab-pre">{card.objective}</dd>
        </div>
        <div className="sc-fact">
          <dt>Participants</dt>
          <dd>{card.participants.map(session_label).join(', ')}</dd>
        </div>
        <div className="sc-fact">
          <dt>Paths in scope</dt>
          <dd>{card.scope.join(', ')}</dd>
        </div>
        <div className="sc-fact">
          <dt>Autonomy level</dt>
          <dd className="ab-level__body">
            <span className="ab-level__name">{LEVEL_LABEL[card.level]}</span>
            {info && <LevelRules info={info} />}
          </dd>
        </div>
        <div className="sc-fact">
          <dt>Priority</dt>
          <dd>{PRIORITY[card.priority].label}</dd>
        </div>
        {card.dependsOn.length > 0 && (
          <div className="sc-fact">
            <dt>Depends on</dt>
            <dd>
              {card.dependsOn
                .map((d) => {
                  const other = items.find((c) => c.id === d);
                  return `#${d} ${other?.title ?? ''} (${other ? COLUMNS.find((c) => c.id === other.column)?.label : 'missing'})`;
                })
                .join(', ')}
            </dd>
          </div>
        )}
        <div className="sc-fact">
          <dt>Verification</dt>
          <dd>
            {card.status === 'verified'
              ? `Accepted by you, from run #${card.verifiedBy ?? '?'} by a session that did not do the work.`
              : v
                ? `Run #${v.run} by ${session_label(v.who)} finished successfully. Read its report, then accept or reopen.`
                : 'Not verified. A participant’s report of success does not count.'}
          </dd>
        </div>
      </dl>
      {p.outside.length > 0 && (
        <p role="alert">
          Files touched outside the scope (observed, not prevented: monitored agent CLIs are not contained):{' '}
          {p.outside.join(', ')}
        </p>
      )}
      <div className="ab-actions">
        {card.status === 'active' && (
          <button className="btn btn--primary" onClick={() => set_panel(panel === 'work' ? '' : 'work')}>
            Start work…
          </button>
        )}
        {card.status === 'completed' && (
          <button className="btn btn--primary" onClick={() => set_panel(panel === 'verify' ? '' : 'verify')}>
            Request verification…
          </button>
        )}
        {actions(card).map((a) =>
          a.action === 'cancel' && confirmCancel ? (
            <span key="cancel" role="group" aria-label="Confirm cancelling">
              <span className="muted">Cancel for good? It cannot be reopened. </span>
              <button className="btn" onClick={() => (set_confirm_cancel(false), act('cancel'))}>
                Yes, cancel it
              </button>
              <button className="btn" onClick={() => set_confirm_cancel(false)}>
                Keep it
              </button>
            </span>
          ) : (
            <button
              key={a.action}
              className="btn"
              onClick={() => (a.action === 'cancel' ? set_confirm_cancel(true) : act(a.action))}
            >
              {a.action === 'cancel' ? 'Cancel assignment…' : a.label}
            </button>
          ),
        )}
        {card.status !== 'cancelled' && card.status !== 'verified' && (
          <button className="btn" onClick={() => set_panel(panel === 'edit' ? '' : 'edit')}>
            Edit…
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {panel === 'edit' && <AssignmentForm repo={repo} items={items} editing={card} done={() => set_panel('')} />}
      {(panel === 'work' || panel === 'verify') && (
        <RunForm repo={repo} card={card} role={panel} done={() => set_panel('')} />
      )}
      <details open={card.runs.length > 0}>
        <summary>Runs ({card.runs.length})</summary>
        {card.runs.length ? (
          <table className="sc-table">
            <thead>
              <tr>
                <th>Run</th>
                <th>Session</th>
                <th>Role</th>
                <th>Started</th>
                <th>Result</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {[...card.runs].reverse().map((r) => (
                <tr key={`${r.launch}/${r.run}`}>
                  <td>#{r.run}</td>
                  <td>{session_label(r.who)}</td>
                  <td>{r.role === 'verify' ? 'Verification' : 'Work'}</td>
                  <td>{format_time(r.startedMs)}</td>
                  <td>
                    {r.outcome === null
                      ? 'Running'
                      : r.outcome === 'succeeded'
                        ? 'CLI finished successfully'
                        : r.outcome === 'incomplete'
                          ? 'Incomplete: some actions were refused'
                          : r.outcome === 'interrupted'
                          ? 'Unknown: Spectra closed during the run'
                          : r.outcome === 'stopped'
                            ? 'Stopped'
                            : 'Failed'}
                    {r.outsideScope.length > 0 && ` · ${r.outsideScope.length} outside scope`}
                  </td>
                  <td>
                    {r.launch === launch && (
                      <button className="btn sc-link" onClick={() => open(r.who.provider, r.who.slot)}>
                        Transcript
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No runs yet.</p>
        )}
      </details>
      <details>
        <summary>History ({card.history.length})</summary>
        <ol className="plain">
          {[...card.history].reverse().map((h, i) => (
            <li key={i}>
              {format_time(h.atMs)}: {h.what}
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}

function AssignmentCard({ card, selected, pick }: { card: Card; selected: boolean; pick: () => void }) {
  const p = progress(card);
  return (
    <li>
      <button
        className={`ab-card${selected ? ' is-active' : ''}`}
        aria-pressed={selected}
        aria-label={`Assignment ${card.id}: ${card.title}`}
        onClick={pick}
      >
        <span className="ab-card__title">
          <span className={`ab-prio ab-prio--${card.priority}`} title={`${PRIORITY[card.priority].label} priority`}>
            <span aria-hidden="true">{PRIORITY[card.priority].glyph}</span>
            <span className="visually-hidden">{PRIORITY[card.priority].label} priority</span>
          </span>{' '}
          #{card.id} {card.title}
        </span>
        <span className="ab-card__meta">
          {card.participants.map(session_label).join(' ')} · {LEVEL_LABEL[card.level]}
        </span>
        <span className="ab-card__meta">
          {p.running > 0 && `${p.running} running · `}
          {p.succeeded} finished{p.incomplete > 0 && ` · ${p.incomplete} incomplete`}{p.failed > 0 && ` · ${p.failed} failed`}
          {card.blockedBy.length > 0 && ` · waits for #${card.blockedBy.join(', #')}`}
        </span>
        {p.outside.length > 0 && <span className="ab-card__warn">▲ {p.outside.length} outside scope</span>}
      </button>
    </li>
  );
}

export function AssignmentBoard({ repo }: { repo: string }) {
  const { board, error } = useBoard(repo);
  const [creating, set_creating] = useState(false);
  const [selected, set_selected] = useState<number | null>(null);
  const items = board?.items ?? [];
  const card = items.find((c) => c.id === selected);
  const columns = COLUMNS.filter((c) => c.id !== 'paused' && c.id !== 'cancelled');
  const extra = COLUMNS.filter((c) => (c.id === 'paused' || c.id === 'cancelled') && in_column(items, c.id).length);
  return (
    <div className="ab">
      {error && <p role="alert">{error}</p>}
      <div className="ab-actions">
        <button className="btn btn--primary" onClick={() => set_creating(!creating)} aria-expanded={creating}>
          New assignment…
        </button>
        <span className="muted">
          Assignments are saved on this computer. Runs under an assignment are limited to its sessions; scope is
          monitored, not enforced.
        </span>
      </div>
      {creating && <AssignmentForm repo={repo} items={items} done={() => set_creating(false)} />}
      {board && !items.length && !creating && <p className="muted">No assignments in this repository yet.</p>}
      {items.length > 0 && (
        <div className="ab-board">
          {[...columns, ...extra].map((col) => {
            const cards = in_column(items, col.id);
            return (
              <section key={col.id} className="ab-col" aria-label={`${col.label} (${cards.length})`}>
                <h3 className="ab-col__title">
                  {col.label} <span className="muted">{cards.length}</span>
                </h3>
                <ul className="ab-col__list">
                  {cards.map((c) => (
                    <AssignmentCard
                      key={c.id}
                      card={c}
                      selected={c.id === selected}
                      pick={() => set_selected(c.id === selected ? null : c.id)}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      {card && board && <AssignmentDetails key={card.id} repo={repo} card={card} items={items} launch={board.launch} />}
    </div>
  );
}
