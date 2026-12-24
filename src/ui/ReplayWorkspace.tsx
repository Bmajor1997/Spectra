import { useCallback, useEffect, useMemo, useState } from 'react';
import { bridge, type TimelineEntry, type TimelineRead } from '../bridge';
import {
  SPEEDS,
  byActors,
  conversation,
  delay,
  gaps,
  nextSignificant,
  past,
  pastRisks,
  reconstruct,
  significant,
  span,
  usePlaybackMarks,
} from '../state/playback';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { SOURCE_LABEL, values } from '../state/timeline';

type Tab = 'files' | 'runs' | 'checks' | 'incidents' | 'assignments';
const TABS: { id: Tab; label: string }[] = [
  { id: 'files', label: 'Files' },
  { id: 'runs', label: 'Runs' },
  { id: 'checks', label: 'Checks' },
  { id: 'incidents', label: 'Incidents' },
  { id: 'assignments', label: 'Assignments' },
];

const when = (at: number) =>
  new Date(at).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

const Tag = ({ e }: { e: Pick<TimelineEntry, 'source'> }) => (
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
  const setMarks = usePlaybackMarks((s) => s.set);
  const clearMarks = usePlaybackMarks((s) => s.clear);
  const [read, setRead] = useState<TimelineRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actors, setActors] = useState<ReadonlySet<string>>(new Set());
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(SPEEDS[1]);
  const [follow, setFollow] = useState(true);
  const [tab, setTab] = useState<Tab>('files');
  const [run, setRun] = useState<number | null>(null);

  const load = useCallback(() => {
    if (!repoId || !bridge.canRunAgents) return;
    setPlaying(false);
    bridge
      .timeline(repoId)
      .then((r) => {
        setRead(r);
        setError(null);
        setI(Number.MAX_SAFE_INTEGER);
      })
      .catch((e: unknown) => setError(String(e)));
  }, [repoId]);
  useEffect(load, [load]);
  useEffect(() => clearMarks, [clearMarks]);

  // Commits are Git's: they are no step of what Spectra saw, and the record does not hold them.
  const all = useMemo(() => read?.entries.filter((e) => e.event !== 'commit') ?? [], [read]);
  const entries = useMemo(() => byActors(all, actors), [all, actors]);
  const last = entries.length - 1;
  const step = Math.max(0, Math.min(i, last));
  const current = entries[step];
  const state = useMemo(() => reconstruct(entries, step), [entries, step]);
  const holes = useMemo(() => gaps(entries), [entries]);
  const people = useMemo(() => values(all, 'actor'), [all]);

  useEffect(() => {
    if (!playing) return;
    if (step >= last) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setI(step + 1), delay(entries, step, speed));
    return () => clearTimeout(t);
  }, [playing, step, last, entries, speed]);

  // Marks in space and, if asked, the camera on the entry's file. Neither is recorded as navigation.
  // Guardian and each agent as the whole record has them: choosing actors only chooses which agents are drawn.
  const then = useMemo(() => {
    if (!current) return undefined;
    const { agents, guardian } = past(all, all.indexOf(current));
    return { guardian, agents: actors.size ? agents.filter((a) => actors.has(a.id)) : agents };
  }, [all, current, actors]);
  const risks = useMemo(() => (current ? pastRisks(all, all.indexOf(current)) : []), [all, current]);
  useEffect(() => {
    setMarks(new Map(state.files.map((f) => [f.path, f.source])), current?.path ?? null, then, risks);
    const idx = current?.path ? model?.byPath.get(current.path) : undefined;
    if (follow && idx !== undefined) useSpectra.getState().focusNode(idx, { record: false, quiet: true });
  }, [state, current, follow, model, setMarks, then, risks]);

  if (!repoId) return null;
  const leave = () => {
    setPlaying(false);
    clearMarks();
    go('explorer');
  };
  const jump = (dir: 1 | -1) => {
    const k = nextSignificant(entries, step, dir);
    if (k < 0) return;
    setPlaying(false);
    setI(k);
  };
  const inTree = (path: string) => !!model?.byPath.has(path);
  const show = (path: string) => {
    const idx = model?.byPath.get(path);
    if (idx === undefined) return;
    useSpectra.getState().select(idx);
    useSpectra.getState().focusNode(idx, { record: false, quiet: true });
  };
  const toggleActor = (a: string) => {
    const next = new Set(actors);
    if (next.has(a)) next.delete(a);
    else next.add(a);
    setActors(next);
    setI(Number.MAX_SAFE_INTEGER);
  };
  const gapBefore = holes.get(step);
  const selected = run ?? state.runs[0]?.run ?? null;
  const talk = selected === null ? [] : conversation(entries, step, selected);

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
            Record starts {when(all[0].atMs)} · {all.length} entries.{' '}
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
                  onClick={() => toggleActor(a)}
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
                  onClick={() => (setPlaying(false), setI(Math.max(0, step - 1)))}
                  aria-label="Step back"
                >
                  ◀
                </button>
                <button
                  className="btn btn--primary"
                  onClick={() => (step >= last && !playing ? (setI(0), setPlaying(true)) : setPlaying(!playing))}
                  aria-label={playing ? 'Pause' : 'Play'}
                >
                  {playing ? 'Pause' : 'Play'}
                </button>
                <button
                  className="btn"
                  onClick={() => (setPlaying(false), setI(Math.min(last, step + 1)))}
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
                  onChange={(e) => setSpeed(Number(e.target.value))}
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
                aria-valuetext={current ? `${step + 1} of ${last + 1}, ${when(current.atMs)}` : undefined}
                onChange={(e) => (setPlaying(false), setI(Number(e.target.value)))}
              />
              <p className="rp-pos">
                {step + 1} / {last + 1} · {current && when(current.atMs)}
                <label className="rp-follow">
                  <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow in
                  space
                </label>
              </p>
              {gapBefore !== undefined && (
                <p className="rp-note tone-warning">Nothing was recorded for {span(gapBefore)} before this entry.</p>
              )}
              {current && (
                <article className={`rp-current${significant(current) ? ' rp-current--key' : ''}`} aria-live="polite">
                  <p className="rp-current__line">
                    <Tag e={current} /> <b>{current.category}</b> · {current.actor} · <span>{current.outcome}</span>
                  </p>
                  <p className="rp-current__text">{current.summary || '—'}</p>
                  {current.path && !inTree(current.path) && (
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
                    onClick={() => setTab(t.id)}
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
                          {inTree(f.path) ? (
                            <button className="tl-link mono" onClick={() => show(f.path)}>
                              {f.path}
                            </button>
                          ) : (
                            <span className="mono muted" title="Not in the repository now">
                              {f.path} (gone)
                            </span>
                          )}{' '}
                          <Tag e={f} />{' '}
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
                              onClick={() => setRun(r.run)}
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
                              <span className="muted mono">{when(m.atMs)}</span> <Tag e={m} /> {m.summary}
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
                          <span className="mono">{c.summary}</span> <span className="muted">{when(c.atMs)}</span>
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
                            · {c.summary} · {when(c.atMs)}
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
                                {when(h.atMs)} · {h.outcome}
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
