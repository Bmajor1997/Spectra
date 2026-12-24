import { useEffect, useRef, useState, type ReactNode } from 'react';
import { format_date_time, useCenter } from '../guardian/center';
import { advice_of, is_linked, standing_of, type Incident } from '../guardian/incidents';
import { show_risk } from '../state/risks';
import { useDiagnostics } from '../state/diagnostics';
import { show_problems } from '../state/views';
import { agent_items, open_from_event } from './ContextMenu';
import { RiskWord } from './Risks';
import { useAgents } from '../state/agents';
import { refresh_guardian } from '../state/guardian';
import { useSpectra } from '../state/store';
import { map_beside } from '../state/views';
import { open_file } from './menus';

const SHOWN = 12;

function IncidentFiles({ incident: i }: { incident: Incident }) {
  const model = useSpectra((s) => s.model);
  if (i.kind === 'conversation') return <p>None: the message was not delivered.</p>;
  if (!i.changed) return <p>Not known: Spectra has no transcript of it from this launch. Look in Review.</p>;
  if (!i.changed.length && !i.outside.length && !i.complete)
    return <p>Not known: the transcript no longer holds all that this run said. Look in Review.</p>;
  if (i.run === null) return <p>None: what Guardian refused did not run.</p>;
  if (!i.changed.length && !i.outside.length)
    return <p>It reported none. Look in Review for changes that it did not report.</p>;
  const show = (path: string) => {
    const at = model?.byPath.get(path);
    if (at === undefined) return;
    if (map_beside()) useSpectra.getState().focus_node(at, { quiet: true });
    else open_file(at);
  };
  return (
    <>
      <ul className="plain incident__files">
        {i.outside.map((p) => (
          <li key={p}>
            <span className="tone-error">Outside the repository</span> <code>{p}</code>
          </li>
        ))}
        {i.changed.slice(0, SHOWN).map((p) => (
          <li key={p}>
            {model?.byPath.has(p) ? (
              <button className="tl-link mono" title="Show on the map" onClick={() => show(p)}>
                {p}
              </button>
            ) : (
              <>
                <code>{p}</code> <span className="muted">not on the map</span>
              </>
            )}
          </li>
        ))}
        {i.changed.length > SHOWN && <li className="muted">and {i.changed.length - SHOWN} more</li>}
      </ul>
      <p className="muted">
        As the agent reported them in run #{i.run}; there may be others. On the map they pulse red.
      </p>
    </>
  );
}

function FindingLocation({ incident: i }: { incident: Incident }) {
  const model = useSpectra((s) => s.model);
  const { path, line } = i.finding!;
  if (!model?.byPath.has(path))
    return (
      <p>
        <code>{path}</code> <span className="muted">not on the map</span>
      </p>
    );
  return (
    <button className="tl-link mono" title="Show on the map" onClick={() => show_risk(i)}>
      {path}
      {line ? `:${line}` : ''}
    </button>
  );
}

function FindingEvidence({ of: f }: { of: NonNullable<Incident['finding']> }) {
  return (
    <>
      <p>
        Reported by {f.tool}
        {f.rule && (
          <>
            , rule <code>{f.rule}</code>
          </>
        )}
        , in the scan of {format_date_time(f.at)}: <code>{f.command}</code>
      </p>
      <p className="muted">
        Which agent or person wrote it is not known. A scan reports; Guardian has not contained anything for it.
      </p>
    </>
  );
}

/** The scanner's own words, marked as such: text to read, never something Spectra checked or follows. */
function FindingAdvice({ of: a }: { of: NonNullable<NonNullable<Incident['finding']>['advice']> }) {
  const [copied, set_copied] = useState(false);
  const link = a.link;
  return (
    <>
      {a.about && <p className="incident__said">{a.about}</p>}
      {a.help && (
        <>
          <h4>How it says to fix it</h4>
          <p className="incident__said">{a.help}</p>
        </>
      )}
      {link && (
        <p>
          <code className="incident__link">{link}</code>{' '}
          <button
            className="btn btn--ghost"
            onClick={() =>
              void navigator.clipboard
                ?.writeText(link)
                .then(() => set_copied(true))
                .catch(() => {})
            }
          >
            {copied ? 'Copied' : 'Copy link'}
          </button>
        </p>
      )}
      <p className="muted">From the scanner&apos;s report. Spectra has not checked it.</p>
    </>
  );
}

function FindingActions({ incident: i }: { incident: Incident }) {
  const f = i.finding!;
  const [error, set_error] = useState('');
  const here = useSpectra((s) => !!s.model?.byPath.has(f.path));
  const running = useDiagnostics((s) =>
    [...s.runs.values()].flat().some((r) => r.command === f.command && r.result === null),
  );
  return (
    <>
      <button
        className="btn btn--primary"
        disabled={!here}
        title={here ? undefined : 'Spectra does not show this file: it is ignored or no longer there'}
        onClick={() => useDiagnostics.getState().show_at(f.path, f.line ?? 1, 1)}
      >
        Open the file
      </button>
      <button
        className="btn"
        aria-haspopup="menu"
        onClick={(e) =>
          open_from_event(
            e,
            f.path,
            agent_items({ kind: 'error', message: i.title, path: f.path, line: f.line ?? undefined, source: 'check' }),
          )
        }
      >
        Ask an agent…
      </button>
      <button
        className="btn"
        disabled={running}
        onClick={() => {
          set_error('');
          show_problems(true);
          useDiagnostics
            .getState()
            .run_check(f.command)
            .catch((e: unknown) => set_error(String(e)));
        }}
      >
        {running ? 'Scan running…' : 'Run the scan again'}
      </button>
      {error && <p role="alert">{error}</p>}
      <p className="muted">
        Closing this, or dismissing it in Problems, does not resolve it. A whole scan without it does.
      </p>
    </>
  );
}

/** One incident, whole: what happened, what it touched, what led to it, and what can be done about it. */
export function IncidentCard({ incident: i, children }: { incident: Incident; children?: ReactNode }) {
  const pointed = useCenter((s) => is_linked(i, s));
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!pointed) return;
    card.current?.scrollIntoView({ block: 'start' });
    card.current?.focus({ preventScroll: true });
    // Followed once: afterwards the page is the reader's to move.
    useCenter.setState({ incident: null, asOf: null });
  }, [pointed]);
  return (
    <article className="card incident" ref={card} tabIndex={-1} aria-label={i.title}>
      <header className="card__head">
        <h3 className="card__title">
          <RiskWord level={i.severity} /> · {i.title}
        </h3>
        <span className={i.running.length ? 'tone-error' : 'muted'}>
          {i.finding ? 'Unresolved' : i.running.length ? 'Still running' : i.kind === 'quarantine' ? 'Not running' : 'Not delivered'}
        </span>
      </header>
      <dl className="incident__facts">
        <dt>What happened</dt>
        <dd>{i.why.length ? i.why.map((w) => <p key={w}>{w}</p>) : <p>Guardian gave no reason.</p>}</dd>
        <dt>Status</dt>
        <dd>
          <p>{standing_of(i)}</p>
          <p className="muted">
            {i.since ? `First seen ${format_date_time(i.since)}. ` : 'When it began is not known. '}
            {advice_of(i)}
          </p>
        </dd>
        <dt>{i.finding ? 'File' : 'Files it changed'}</dt>
        <dd>{i.finding ? <FindingLocation incident={i} /> : <IncidentFiles incident={i} />}</dd>
        <dt>{i.finding ? 'Evidence' : 'What led to it'}</dt>
        <dd>
          {i.finding ? (
            <FindingEvidence of={i.finding} />
          ) : i.events.length ? (
            <ol className="plain">
              {i.events.map((e) => (
                <li key={e.seq}>
                  <span className="mono muted">{format_date_time(e.atMs)}</span> {e.category}: {e.outcome} ·{' '}
                  <span className="muted">{e.resource}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p>No event from this launch. The audit journal has its receipts.</p>
          )}
        </dd>
        {i.finding?.advice && (
          <>
            <dt>What the scanner says</dt>
            <dd>
              <FindingAdvice of={i.finding.advice} />
            </dd>
          </>
        )}
        <dt>What you can do</dt>
        <dd className="incident__do">
          {i.finding && <FindingActions incident={i} />}
          {i.running.map((run) => (
            <button
              key={run}
              className="btn btn--primary"
              onClick={() => void useAgents.getState().stop(run).finally(refresh_guardian)}
            >
              Stop run #{run}
            </button>
          ))}
          {i.session && (
            <button className="btn" onClick={() => useAgents.getState().open_session(i.session!.agent, i.session!.slot)}>
              Open its session
            </button>
          )}
          {children}
          <button className="btn btn--ghost" onClick={() => useCenter.getState().go('Audit History')}>
            Audit history
          </button>
        </dd>
      </dl>
    </article>
  );
}
