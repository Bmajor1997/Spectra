import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { bridge, type TimelineEntry, type TimelineRead, type TimelineSource } from '../bridge';
import { incidents_of_entry } from '../guardian/incidents';
import { useOpenRisks } from '../state/lens';
import { useRiskList } from '../state/risks';
import { usePageTitle } from '../state/views';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { open_from_event, type MenuItem } from './ContextMenu';
import { Detached, DetachButton } from './Detached';
import { event_menu, open_guardian } from './menus';
import { ALL, SOURCES, SOURCE_LABEL, day_label, filter_entries, is_severe, distinct_values, type TimelineFilter } from '../state/timeline';

const SOURCE_TAG: Record<TimelineSource, string> = { observed: 'observed', reported: 'reported', verified: 'verified' };
export const SHOWN = 400;
const format_time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export interface TimelineSourceProps {
  /** Whether there is a native runtime to read from. */
  available: boolean;
  read: () => Promise<TimelineRead | null>;
  /** Whether a path is a link, and what following it does. */
  can_open: (path: string) => boolean;
  on_open: (path: string) => void;
  openTitle: string;
  /** Deletes the timeline after a native confirmation (main window only). */
  clear?: () => Promise<boolean>;
  /** What can be done with an entry (main window only: the detached one is read-only). */
  menu?: (entry: TimelineEntry) => MenuItem[];
  /** The way to the incident an entry began, while that is open (main window only). */
  incident?: (entry: TimelineEntry) => { label: string; run: () => void } | undefined;
  /** Extra controls in the filter row (e.g. open in its own window). */
  actions?: ReactNode;
}

/** Read the timeline now, every five seconds, and when asked to. */
export function useTimelineRead(available: boolean, read_timeline: () => Promise<TimelineRead | null>) {
  // What was read belongs to its reader (one per repository): a new one starts empty, and an answer
  // that arrives after the change is dropped.
  const [got, set_got] = useState<{ from: unknown; read: TimelineRead | null; error: string | null }>({
    from: read_timeline,
    read: null,
    error: null,
  });
  const reader = useRef(read_timeline);
  useEffect(() => {
    reader.current = read_timeline;
  }, [read_timeline]);
  const { read, error } = got.from === read_timeline ? got : { read: null, error: null };
  const set_error = useCallback(
    (error: string | null) =>
      set_got((g) => ({ from: read_timeline, read: g.from === read_timeline ? g.read : null, error })),
    [read_timeline],
  );
  const load = useCallback(() => {
    if (!available) return;
    const current = () => reader.current === read_timeline;
    read_timeline()
      .then((read) => current() && set_got({ from: read_timeline, read, error: null }))
      .catch((e: unknown) => current() && set_error(String(e)));
  }, [available, read_timeline, set_error]);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);
  return { read, error, set_error, load };
}

/** Timeline entries, newest first, under their days. At most the latest 400. */
export function TimelineList({
  entries,
  can_open,
  on_open,
  openTitle,
  menu,
  incident,
}: { entries: readonly TimelineEntry[] } & Pick<
  TimelineSourceProps,
  'can_open' | 'on_open' | 'openTitle' | 'menu' | 'incident'
>) {
  let lastDay = '';
  return (
    <ol className="tl-list">
      {entries.slice(0, SHOWN).map((e, i) => {
        const d = day_label(e.atMs);
        const head = d !== lastDay;
        const toIncident = incident?.(e);
        lastDay = d;
        return (
          <li key={`${e.atMs}-${i}`} className={`tl-row${is_severe(e) ? ' tl-row--severe' : ''}`}>
            {head && <h2 className="tl-day">{d}</h2>}
            <div
              className="tl-line"
              {...(menu && {
                'data-ctx': true,
                tabIndex: 0,
                onContextMenu: (ev: MouseEvent<HTMLElement>) => open_from_event(ev, e.summary, menu(e)),
              })}
            >
              <span className="tl-time mono">{format_time(e.atMs)}</span>
              <span className={`tl-source tl-source--${e.source}`} title={SOURCE_LABEL[e.source]}>
                {SOURCE_TAG[e.source]}
              </span>
              <span className="tl-cat">{e.category}</span>
              <span className="tl-actor">{e.actor}</span>
              <span className={`tl-outcome${is_severe(e) ? ' tone-error' : ''}`}>{e.outcome}</span>
              <span className="tl-summary">
                {e.path && can_open(e.path) ? (
                  <button className="tl-link mono" onClick={() => on_open(e.path!)} title={openTitle}>
                    {e.summary}
                  </button>
                ) : (
                  e.summary
                )}
                {toIncident && (
                  <>
                    {' '}
                    <button
                      className="btn btn--ghost tl-incident"
                      aria-label={`${toIncident.label}: ${e.summary}`}
                      onClick={toIncident.run}
                    >
                      {toIncident.label}
                    </button>
                  </>
                )}
                {e.run !== undefined && <span className="muted"> · run #{e.run}</span>}
              </span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** The timeline list and filters, shared by the page and its detached window. */
export function TimelineView({
  available,
  read: read_timeline,
  can_open,
  on_open,
  openTitle,
  clear: clear_timeline,
  menu,
  incident,
  actions,
}: TimelineSourceProps) {
  const { read, error, set_error, load } = useTimelineRead(available, read_timeline);
  const [f, set_f] = useState<TimelineFilter>(ALL);

  const entries = useMemo(() => read?.entries ?? [], [read]);
  const shown = useMemo(() => filter_entries(entries, f), [entries, f]);
  const categories = useMemo(() => distinct_values(entries, 'category'), [entries]);
  const actors = useMemo(() => distinct_values(entries, 'actor'), [entries]);

  const toggle = <T,>(set: ReadonlySet<T>, v: T) => {
    const next = new Set(set);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    return next;
  };
  const clear = () => {
    clear_timeline?.()
      .then((deleted) => deleted && load())
      .catch((e: unknown) => set_error(String(e)));
  };

  return (
    <>
      {!available ? (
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
              onChange={(e) => set_f({ ...f, query: e.target.value })}
            />
            {SOURCES.map((s) => (
              <label key={s} className="tl-check" title={SOURCE_LABEL[s]}>
                <input
                  type="checkbox"
                  checked={f.sources.has(s)}
                  onChange={() => set_f({ ...f, sources: toggle(f.sources, s) })}
                />
                <span className={`tl-source tl-source--${s}`}>{SOURCE_TAG[s]}</span>
              </label>
            ))}
            <select
              className="tl-input"
              aria-label="Who"
              value={f.actor}
              onChange={(e) => set_f({ ...f, actor: e.target.value })}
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
            {clear_timeline && (
              <button className="btn btn--ghost" onClick={clear} disabled={!entries.some((e) => e.event !== 'commit')}>
                Delete timeline…
              </button>
            )}
            {actions}
          </div>
          {categories.length > 0 && (
            <div className="tl-cats" aria-label="Categories">
              {categories.map((c) => (
                <button
                  key={c}
                  className={`chip tl-chip${f.categories.has(c) ? ' tl-chip--on' : ''}`}
                  aria-pressed={f.categories.has(c)}
                  onClick={() => set_f({ ...f, categories: toggle(f.categories, c) })}
                >
                  {c}
                </button>
              ))}
            </div>
          )}
          {error && <p className="tone-error">The timeline could not be read: {error}</p>}
          {read?.error && <p className="tone-error">{read.error}</p>}
          {read?.commitsError && <p className="tone-error">The commits could not be read: {read.commitsError}</p>}
          {read && (read.truncated || read.skipped > 0) && (
            <p className="muted">
              {read.truncated ? 'Only the latest 5,000 entries are shown. ' : ''}
              {read.skipped
                ? `${read.skipped} unreadable ${read.skipped === 1 ? 'line was' : 'lines were'} skipped.`
                : ''}
            </p>
          )}
          {read && !entries.some((e) => e.event !== 'commit') && !read.error && (
            <p className="muted">
              Nothing recorded yet. Approvals, agent runs, assignment changes, checks, saves and changes of branch or
              HEAD are added as they happen. Earlier activity was not recorded.
            </p>
          )}
          {entries.length > 0 && !shown.length && <p className="muted">No entries match these filters.</p>}
          <TimelineList entries={shown} can_open={can_open} on_open={on_open} openTitle={openTitle} menu={menu} incident={incident} />
          {shown.length > SHOWN && (
            <p className="muted">
              Showing the latest {SHOWN} of {shown.length} matching entries. Narrow the filters to see older ones.
            </p>
          )}
        </>
      )}
    </>
  );
}

/**
 * The repository's persistent activity timeline (brief §29). Read-only: it
 * shows retained entries and never re-runs or changes anything. It can be
 * opened in its own window (src/panel); while it is, this page says so.
 */
export function TimelinePage() {
  const repoId = useSpectra((s) => s.repoId);
  const model = useSpectra((s) => s.model);
  const go = useShell((s) => s.go);
  const read = useCallback(() => (repoId ? bridge.timeline(repoId) : Promise.resolve(null)), [repoId]);
  const title = usePageTitle('Activity Timeline');
  const clear = useCallback(() => (repoId ? bridge.clear_timeline(repoId) : Promise.resolve(false)), [repoId]);
  const risks = useOpenRisks();
  if (!repoId) return null;
  const incident = (e: TimelineEntry) => {
    const all = incidents_of_entry(e, risks);
    const [first] = all;
    if (!first) return undefined;
    if (all.length === 1) return { label: 'Open incident', run: () => open_guardian('Threats and Incidents', first.id) };
    const only = { ids: all.map((i) => i.id), name: e.path! };
    return { label: `Show the ${all.length} alike`, run: () => useRiskList.setState({ open: true, only, level: null }) };
  };
  const open = (path: string) => {
    const i = model?.byPath.get(path);
    if (i === undefined) return;
    go('explorer');
    useSpectra.getState().select(i);
    useSpectra.getState().focus_node(i);
  };
  return (
    <section className="page" aria-label="Activity Timeline">
      <header className="page__head">
        <h1 className="page__title">{title}</h1>
        <p className="page__lead">
          What happened in this repository, kept on this device. Each entry says how Spectra knows it.
        </p>
        <details className="how page__lead">
          <summary>How this works</summary>
          <b>Observed</b>: Spectra did or saw it. <b>Reported</b>: an agent said so; it was not checked against the disk.{' '}
          <b>Verified</b>: confirmed independently. Commits are read from the repository itself: the latest 200 of the
          open branch, which deleting the timeline leaves alone.
        </details>
      </header>
      <Detached panel="timeline" repoId={repoId}>
        <TimelineView
          available={bridge.canRunAgents}
          read={read}
          clear={clear}
          can_open={(p) => !!model?.byPath.has(p)}
          on_open={open}
          openTitle="Show in Live Explorer"
          menu={(e) => {
            const way = incident(e);
            return [...(way ? [way] : []), ...event_menu(e)];
          }}
          incident={incident}
          actions={<DetachButton panel="timeline" repoId={repoId} />}
        />
      </Detached>
    </section>
  );
}
