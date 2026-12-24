import { useEffect, useRef, type ReactNode } from 'react';
import { SEVERITY, stamp, useCenter } from '../guardian/center';
import type { Incident } from '../guardian/incidents';
import { useAgents } from '../state/agents';
import { refreshGuardian } from '../state/guardian';
import { useSpectra } from '../state/store';
import { mapBeside } from '../state/views';
import { openFile } from './menus';

const SHOWN = 12;

function Files({ incident: i }: { incident: Incident }) {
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
    if (mapBeside()) useSpectra.getState().focusNode(at, { quiet: true });
    else openFile(at);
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
        As the agent reported them in run #{i.run}; there may be others. On the map they have a red diamond.
      </p>
    </>
  );
}

/** One incident, whole: what happened, what it touched, what led to it, and what can be done about it. */
export function IncidentCard({ incident: i, children }: { incident: Incident; children?: ReactNode }) {
  const pointed = useCenter((s) => s.incident === i.id);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!pointed) return;
    card.current?.scrollIntoView({ block: 'nearest' });
    card.current?.focus({ preventScroll: true });
    // Followed once: afterwards the page is the reader's to move.
    useCenter.setState({ incident: null });
  }, [pointed]);
  return (
    <article className="card incident" ref={card} tabIndex={-1} aria-label={i.title}>
      <header className="card__head">
        <h3 className="card__title">
          <span aria-hidden="true">{SEVERITY.critical.glyph}</span> {i.title}
        </h3>
        <span className={i.running.length ? 'tone-error' : 'muted'}>
          {i.running.length ? 'Still running' : i.kind === 'quarantine' ? 'Not running' : 'Not delivered'}
        </span>
      </header>
      <dl className="incident__facts">
        <dt>What happened</dt>
        <dd>{i.why.length ? i.why.map((w) => <p key={w}>{w}</p>) : <p>Guardian gave no reason.</p>}</dd>
        <dt>Files it changed</dt>
        <dd>
          <Files incident={i} />
        </dd>
        <dt>What led to it</dt>
        <dd>
          {i.events.length ? (
            <ol className="plain">
              {i.events.map((e) => (
                <li key={e.seq}>
                  <span className="mono muted">{stamp(e.atMs)}</span> {e.category}: {e.outcome} ·{' '}
                  <span className="muted">{e.resource}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p>No event from this launch. The audit journal has its receipts.</p>
          )}
        </dd>
        <dt>What you can do</dt>
        <dd className="incident__do">
          {i.running.map((run) => (
            <button
              key={run}
              className="btn btn--primary"
              onClick={() => void useAgents.getState().stop(run).finally(refreshGuardian)}
            >
              Stop run #{run}
            </button>
          ))}
          {i.session && (
            <button className="btn" onClick={() => useAgents.getState().openSession(i.session!.agent, i.session!.slot)}>
              Open its session
            </button>
          )}
          {children}
        </dd>
      </dl>
    </article>
  );
}
