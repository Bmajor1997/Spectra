import { useCallback, useEffect, useMemo, useState } from 'react';
import { bridge, type TimelineRead, type TimelineSource } from '../bridge';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { ALL, SOURCES, SOURCE_LABEL, day, filter, severe, values, type TimelineFilter } from '../state/timeline';

const SOURCE_TAG: Record<TimelineSource, string> = { observed: 'observed', reported: 'reported', verified: 'verified' };
const SHOWN = 400;
const time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/**
 * The repository's persistent activity timeline (brief §29). Read-only: it
 * shows retained entries and never re-runs or changes anything.
 */
export function TimelinePage() {
  const repoId = useSpectra((s) => s.repoId);
  const model = useSpectra((s) => s.model);
  const go = useShell((s) => s.go);
  const [read, setRead] = useState<TimelineRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState<TimelineFilter>(ALL);

  const load = useCallback(() => {
    if (!repoId || !bridge.canRunAgents) return;
    bridge
      .timeline(repoId)
      .then((r) => (setRead(r), setError(null)))
      .catch((e: unknown) => setError(String(e)));
  }, [repoId]);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  const entries = useMemo(() => read?.entries ?? [], [read]);
  const shown = useMemo(() => filter(entries, f), [entries, f]);
  const categories = useMemo(() => values(entries, 'category'), [entries]);
  const actors = useMemo(() => values(entries, 'actor'), [entries]);

  if (!repoId) return null;
  const open = (path: string) => {
    const i = model?.byPath.get(path);
    if (i === undefined) return;
    go('explorer');
    useSpectra.getState().select(i);
    useSpectra.getState().focusNode(i);
  };
  const toggle = <T,>(set: ReadonlySet<T>, v: T) => {
    const next = new Set(set);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    return next;
  };
  const clear = () => {
    bridge
      .clearTimeline(repoId)
      .then((deleted) => deleted && load())
      .catch((e: unknown) => setError(String(e)));
  };

  let lastDay = '';
  return (
    <section className="page" aria-label="Activity Timeline">
      <header className="page__head">
        <h1 className="page__title">Activity Timeline</h1>
        <p className="page__lead">
          What happened in this repository, kept on this device. Each entry says how Spectra knows it: <b>observed</b>{' '}
          (Spectra did or saw it), <b>reported</b> (an agent said so; not checked against the disk) or <b>verified</b>{' '}
          (confirmed independently).
        </p>
      </header>
      {!bridge.canRunAgents ? (
        <p className="muted">
          The activity timeline needs the Spectra desktop app; this browser bridge has no native runtime.
        </p>
      ) : (
        <>
          <div className="tl-filters" role="search">
            <input
              className="tl-input tl-search"
              type="search"
              placeholder="Search summaries, files, outcomes…"
              aria-label="Search the timeline"
              value={f.query}
              onChange={(e) => setF({ ...f, query: e.target.value })}
            />
            {SOURCES.map((s) => (
              <label key={s} className="tl-check" title={SOURCE_LABEL[s]}>
                <input
                  type="checkbox"
                  checked={f.sources.has(s)}
                  onChange={() => setF({ ...f, sources: toggle(f.sources, s) })}
                />
                <span className={`tl-source tl-source--${s}`}>{SOURCE_TAG[s]}</span>
              </label>
            ))}
            <select
              className="tl-input"
              aria-label="Who"
              value={f.actor}
              onChange={(e) => setF({ ...f, actor: e.target.value })}
            >
              <option value="">Everyone</option>
              {actors.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
            <button className="btn btn--ghost" onClick={load}>
              Refresh
            </button>
            <button className="btn btn--ghost" onClick={clear} disabled={!entries.length}>
              Delete timeline…
            </button>
          </div>
          {categories.length > 0 && (
            <div className="tl-cats" aria-label="Categories">
              {categories.map((c) => (
                <button
                  key={c}
                  className={`chip tl-chip${f.categories.has(c) ? ' tl-chip--on' : ''}`}
                  aria-pressed={f.categories.has(c)}
                  onClick={() => setF({ ...f, categories: toggle(f.categories, c) })}
                >
                  {c}
                </button>
              ))}
            </div>
          )}
          {error && <p className="tone-error">The timeline could not be read: {error}</p>}
          {read?.error && <p className="tone-error">{read.error}</p>}
          {read && (read.truncated || read.skipped > 0) && (
            <p className="muted">
              {read.truncated ? 'Only the latest 5,000 entries are shown. ' : ''}
              {read.skipped
                ? `${read.skipped} unreadable ${read.skipped === 1 ? 'line was' : 'lines were'} skipped.`
                : ''}
            </p>
          )}
          {read && !entries.length && !read.error && (
            <p className="muted">
              Nothing recorded yet. Approvals, agent runs, assignment changes, checks, saves and changes of branch or
              HEAD are added as they happen. Earlier activity was not recorded.
            </p>
          )}
          {entries.length > 0 && !shown.length && <p className="muted">No entries match these filters.</p>}
          <ol className="tl-list">
            {shown.slice(0, SHOWN).map((e, i) => {
              const d = day(e.atMs);
              const head = d !== lastDay;
              lastDay = d;
              return (
                <li key={`${e.atMs}-${i}`} className={`tl-row${severe(e) ? ' tl-row--severe' : ''}`}>
                  {head && <h2 className="tl-day">{d}</h2>}
                  <div className="tl-line">
                    <span className="tl-time mono">{time(e.atMs)}</span>
                    <span className={`tl-source tl-source--${e.source}`} title={SOURCE_LABEL[e.source]}>
                      {SOURCE_TAG[e.source]}
                    </span>
                    <span className="tl-cat">{e.category}</span>
                    <span className="tl-actor">{e.actor}</span>
                    <span className={`tl-outcome${severe(e) ? ' tone-error' : ''}`}>{e.outcome}</span>
                    <span className="tl-summary">
                      {e.path && model?.byPath.has(e.path) ? (
                        <button className="tl-link mono" onClick={() => open(e.path!)} title="Show in Live Explorer">
                          {e.summary}
                        </button>
                      ) : (
                        e.summary
                      )}
                      {e.run !== undefined && <span className="muted"> · run #{e.run}</span>}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
          {shown.length > SHOWN && (
            <p className="muted">
              Showing the latest {SHOWN} of {shown.length} matching entries. Narrow the filters to see older ones.
            </p>
          )}
        </>
      )}
    </section>
  );
}
