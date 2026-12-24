import { useCallback, useEffect, useMemo, useState } from 'react';
import { bridge, type TimelineEntry, type TimelineRead } from '../bridge';
import {
  SPEEDS,
  by_actors,
  messages_at,
  step_delay,
  gaps,
  next_significant,
  agents_at,
  risks_at,
  state_at,
  is_significant,
  format_span,
  usePlaybackMarks,
} from '../state/playback';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { SOURCE_LABEL, distinct_values } from '../state/timeline';

type Tab = 'files' | 'runs' | 'checks' | 'incidents' | 'assignments';
const TABS: { id: Tab; label: string }[] = [
  { id: 'files', label: 'Files' },
  { id: 'runs', label: 'Runs' },
  { id: 'checks', label: 'Checks' },
  { id: 'incidents', label: 'Incidents' },
  { id: 'assignments', label: 'Assignments' },
];

const format_when = (at: number) =>
  new Date(at).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

const SourceTag = ({ e }: { e: Pick<TimelineEntry, 'source'> }) => (
  <span className={`tl-source tl-source--${e.source}`} title={SOURCE_LABEL[e.source]}>
    {e.source}
  </span>
);

/**
 * The Replay workspace (brief §30): steps through the repository's retained
 * activity timeline over the live 3D view. It reads the record only. It never
 * writes to the repository, re-runs an agent or re-sends a prompt, and it says
 * where the record has nothing.
 */
export function ReplayDock() {
  const repoId = useSpectra((s) => s.repoId);
  const model = useSpectra((s) => s.model);
  const go = useShell((s) => s.go);
  const set_marks = usePlaybackMarks((s) => s.set);
  const clear_marks = usePlaybackMarks((s) => s.clear);
  const [read, set_read] = useState<TimelineRead | null>(null);
  const [error, set_error] = useState<string | null>(null);
  const [actors, set_actors] = useState<ReadonlySet<string>>(new Set());
  const [i, set_i] = useState(0);
  const [playing, set_playing] = useState(false);
  const [speed, set_speed] = useState<number>(SPEEDS[1]);
  const [follow, set_follow] = useState(true);
  const [tab, set_tab] = useState<Tab>('files');
  const [run, set_run] = useState<number | null>(null);

  const load = useCallback(() => {
    if (!repoId || !bridge.canRunAgents) return;
    set_playing(false);
    bridge
      .timeline(repoId)
      .then((r) => {
        set_read(r);
        set_error(null);
        set_i(Number.MAX_SAFE_INTEGER);
      })
      .catch((e: unknown) => set_error(String(e)));
  }, [repoId]);
  useEffect(load, [load]);
  useEffect(() => clear_marks, [clear_marks]);

  // Commits are Git's: they are no step of what Spectra saw, and the record does not hold them.
  const all = useMemo(() => read?.entries.filter((e) => e.event !== 'commit') ?? [], [read]);
  const entries = useMemo(() => by_actors(all, actors), [all, actors]);
  const last = entries.length - 1;
  const step = Math.max(0, Math.min(i, last));
  const current = entries[step];
  const state = useMemo(() => state_at(entries, step), [entries, step]);
  const holes = useMemo(() => gaps(entries), [entries]);
  const people = useMemo(() => distinct_values(all, 'actor'), [all]);

  useEffect(() => {
    if (!playing) return;
    if (step >= last) {
      set_playing(false);
      return;
    }
    const t = setTimeout(() => set_i(step + 1), step_delay(entries, step, speed));
    return () => clearTimeout(t);
  }, [playing, step, last, entries, speed]);

  // Marks in space and, if asked, the camera on the entry's file. Neither is recorded as navigation.
  // Guardian and each agent as the whole record has them: choosing actors only chooses which agents are drawn.
  const then = useMemo(() => {
    if (!current) return undefined;
    const { agents, guardian } = agents_at(all, all.indexOf(current));
    return { guardian, agents: actors.size ? agents.filter((a) => actors.has(a.id)) : agents };
  }, [all, current, actors]);
  const risks = useMemo(() => (current ? risks_at(all, all.indexOf(current)) : []), [all, current]);
  useEffect(() => {
    set_marks(new Map(state.files.map((f) => [f.path, f.source])), current?.path ?? null, then, risks);
    const idx = current?.path ? model?.byPath.get(current.path) : undefined;
    if (follow && idx !== undefined) useSpectra.getState().focus_node(idx, { record: false, quiet: true });
  }, [state, current, follow, model, set_marks, then, risks]);

  if (!repoId) return null;
  const leave = () => {
    set_playing(false);
    clear_marks();
    go('explorer');
  };
  const jump = (dir: 1 | -1) => {
    const k = next_significant(entries, step, dir);
    if (k < 0) return;
    set_playing(false);
    set_i(k);
  };
  const in_tree = (path: string) => !!model?.byPath.has(path);
  const show = (path: string) => {
    const idx = model?.byPath.get(path);
    if (idx === undefined) return;
    useSpectra.getState().select(idx);
    useSpectra.getState().focus_node(idx, { record: false, quiet: true });
  };
  const toggle_actor = (a: string) => {
    const next = new Set(actors);
    if (next.has(a)) next.delete(a);
    else next.add(a);
    set_actors(next);
    set_i(Number.MAX_SAFE_INTEGER);
  };
  const gapBefore = holes.get(step);
  const selected = run ?? state.runs[0]?.run ?? null;
  const talk = selected === null ? [] : messages_at(entries, step, selected);

  return (
    <aside className="rp-dock" aria-label="Replay">
      <header className="rp-head">
        <h2 className="rp-title">Replay</h2>
        <button className="btn btn--primary" onClick={leave}>
          Return to Live
        </button>
      </header>
      <p className="rp-note">
        Replays the activity timeline recorded on this device. The stars are the repository as it is now: past file
        contents and positions are not retained, and nothing is re-run or changed.
      </p>
      {!bridge.canRunAgents && <p className="muted">Replay needs the Spectra desktop app.</p>}
      {error && <p className="tone-error">The timeline could not be read: {error}</p>}
      {read?.error && <p className="tone-error">{read.error}</p>}
      {read && (read.truncated || read.skipped > 0) && (
        <p className="rp-note tone-warning">
          {read.truncated ? 'Older entries exist beyond the latest 5,000 and are not shown. ' : ''}
          {read.skipped ? `${read.skipped} unreadable ${read.skipped === 1 ? 'entry' : 'entries'} skipped.` : ''}
        </p>
      )}
      {read && !all.length && (
        <p className="muted">
          Nothing is recorded for this repository yet. Activity is recorded from the version that added the timeline on;
          earlier activity cannot be replayed.
        </p>
      )}
      {all.length > 0 && (
        <>
          <p className="rp-note">
            Record starts {format_when(all[0].atMs)} · {all.length} entries.{' '}
            <button className="tl-link" onClick={load}>
              Reload
            </button>{' '}
            to include newer ones. Security risks found before it starts are not in it, and
            of a scan that found or resolved more than 200 only the most serious are.
          </p>
          {people.length > 1 && (
            <div className="tl-cats" aria-label="Agents and people">
              {people.map((a) => (
                <button
                  key={a}
                  className={`chip tl-chip${actors.has(a) ? ' tl-chip--on' : ''}`}
                  aria-pressed={actors.has(a)}
                  onClick={() => toggle_actor(a)}
                >
                  {a}
                </button>
              ))}
            </div>
          )}
          {!entries.length ? (
            <p className="muted">No entries for this selection.</p>
          ) : (
            <>
              <div className="rp-transport" role="group" aria-label="Playback">
                <button
                  className="btn"
                  onClick={() => jump(-1)}
                  title="Previous significant event"
                  aria-label="Previous significant event"
                >
                  ⏮
                </button>
                <button
                  className="btn"
                  onClick={() => (set_playing(false), set_i(Math.max(0, step - 1)))}
                  aria-label="Step back"
                >
                  ◀
                </button>
                <button
                  className="btn btn--primary"
                  onClick={() => (step >= last && !playing ? (set_i(0), set_playing(true)) : set_playing(!playing))}
                  aria-label={playing ? 'Pause' : 'Play'}
                >
                  {playing ? 'Pause' : 'Play'}
                </button>
                <button
                  className="btn"
                  onClick={() => (set_playing(false), set_i(Math.min(last, step + 1)))}
                  aria-label="Step forward"
                >
                  ▶
                </button>
                <button
                  className="btn"
                  onClick={() => jump(1)}
                  title="Next significant event"
                  aria-label="Next significant event"
                >
                  ⏭
                </button>
                <select
                  className="tl-input"
                  aria-label="Playback speed"
                  value={speed}
                  onChange={(e) => set_speed(Number(e.target.value))}
                >
                  {SPEEDS.map((s) => (
                    <option key={s} value={s}>
                      {s}×
                    </option>
                  ))}
                </select>
              </div>
              <input
                className="rp-seek"
                type="range"
                min={0}
                max={last}
                value={step}
                aria-label="Seek"
                aria-valuetext={current ? `${step + 1} of ${last + 1}, ${format_when(current.atMs)}` : undefined}
                onChange={(e) => (set_playing(false), set_i(Number(e.target.value)))}
              />
              <p className="rp-pos">
                {step + 1} / {last + 1} · {current && format_when(current.atMs)}
                <label className="rp-follow">
                  <input type="checkbox" checked={follow} onChange={(e) => set_follow(e.target.checked)} /> Follow in
                  space
                </label>
              </p>
              {gapBefore !== undefined && (
                <p className="rp-note tone-warning">Nothing was recorded for {format_span(gapBefore)} before this entry.</p>
              )}
              {current && (
                <article className={`rp-current${is_significant(current) ? ' rp-current--key' : ''}`} aria-live="polite">
                  <p className="rp-current__line">
                    <SourceTag e={current} /> <b>{current.category}</b> · {current.actor} · <span>{current.outcome}</span>
                  </p>
                  <p className="rp-current__text">{current.summary || '—'}</p>
                  {current.path && !in_tree(current.path) && (
                    <p className="muted">This file is not in the repository now.</p>
                  )}
                </article>
              )}
              <div className="rp-tabs" role="tablist">
                {TABS.map((t) => (
                  <button
                    key={t.id}
                    role="tab"
                    aria-selected={tab === t.id}
                    className={`rp-tab${tab === t.id ? ' rp-tab--on' : ''}`}
                    onClick={() => set_tab(t.id)}
                  >
                    {t.label}
                    <span className="muted">
                      {' '}
                      {t.id === 'files'
                        ? state.files.length
                        : t.id === 'runs'
                          ? state.runs.length
                          : t.id === 'checks'
                            ? state.checks.length
                            : t.id === 'incidents'
                              ? state.incidents.length
                              : state.assignments.length}
                    </span>
                  </button>
                ))}
              </div>
              <div className="rp-panel" role="tabpanel">
                {tab === 'files' &&
                  (state.files.length ? (
                    <ul className="rp-list">
                      {state.files.map((f) => (
                        <li key={f.path}>
                          {in_tree(f.path) ? (
                            <button className="tl-link mono" onClick={() => show(f.path)}>
                              {f.path}
                            </button>
                          ) : (
                            <span className="mono muted" title="Not in the repository now">
                              {f.path} (gone)
                            </span>
                          )}{' '}
                          <SourceTag e={f} />{' '}
                          <span className="muted">
                            {f.outcome} · {f.actor}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">No file named by the record up to here.</p>
                  ))}
                {tab === 'runs' &&
                  (state.runs.length ? (
                    <>
                      <ul className="rp-list">
                        {state.runs.map((r) => (
                          <li key={r.run}>
                            <button
                              className={`tl-link${r.run === selected ? ' rp-on' : ''}`}
                              onClick={() => set_run(r.run)}
                            >
                              run #{r.run}
                            </button>{' '}
                            {r.actor} ·{' '}
                            <span
                              className={r.status === 'failed' || r.status === 'not started' ? 'tone-error' : 'muted'}
                            >
                              {r.status}
                            </span>
                            {r.messages ? (
                              <span className="muted">
                                {' '}
                                · {r.messages} {r.messages === 1 ? 'message' : 'messages'}
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                      <h3 className="conn-sub">Run #{selected} conversation up to here</h3>
                      {talk.length ? (
                        <ol className="rp-talk">
                          {talk.map((m, k) => (
                            <li key={k}>
                              <span className="muted mono">{format_when(m.atMs)}</span> <SourceTag e={m} /> {m.summary}
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p className="muted">No messages recorded for this run up to here.</p>
                      )}
                      <p className="rp-note">
                        Messages are kept shortened (240 characters, the first 40 per run). Prompts are not kept.
                        Reasoning is never part of what Spectra reads.
                      </p>
                    </>
                  ) : (
                    <p className="muted">No agent run recorded up to here.</p>
                  ))}
                {tab === 'checks' &&
                  (state.checks.length ? (
                    <ul className="rp-list">
                      {state.checks.map((c, k) => (
                        <li key={k}>
                          <span className={c.outcome === 'Passed' ? 'tone-ok' : 'tone-error'}>{c.outcome}</span>{' '}
                          <span className="mono">{c.summary}</span> <span className="muted">{format_when(c.atMs)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">No check recorded up to here. Check output is not kept, only its result.</p>
                  ))}
                {tab === 'incidents' &&
                  (state.incidents.length ? (
                    <ul className="rp-list">
                      {state.incidents.map((c, k) => (
                        <li key={k}>
                          <b>{c.category}</b> ·{' '}
                          <span className={c.severity === 'critical' || c.severity === 'high' ? 'tone-error' : ''}>
                            {c.outcome}
                          </span>{' '}
                          · {c.actor}{' '}
                          <span className="muted">
                            · {c.summary} · {format_when(c.atMs)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">No security incident, stop, quarantine or recovery recorded up to here.</p>
                  ))}
                {tab === 'assignments' &&
                  (state.assignments.length ? (
                    <ul className="rp-list">
                      {state.assignments.map((a) => (
                        <li key={a.id}>
                          <b>Assignment {a.id}</b> ·{' '}
                          {a.status ?? <span className="muted">status not in the record</span>}
                          <ol className="rp-talk">
                            {a.history.map((h, k) => (
                              <li key={k} className="muted">
                                {format_when(h.atMs)} · {h.outcome}
                                {h.detail ? ` · ${h.detail}` : ''}
                              </li>
                            ))}
                          </ol>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">
                      No assignment change recorded up to here. Titles and objectives are not part of the record.
                    </p>
                  ))}
              </div>
            </>
          )}
        </>
      )}
    </aside>
  );
}
