import { useEffect, useRef, useState } from 'react';
import type { HistoryRecord } from '../bridge';
import { sender } from '../state/history';
import { SPEEDS, step_delay, last_file, named_files } from '../state/replay';


/**
 * Step through what this conversation's console recorded. Steps that name a
 * file point the scene at it. Nothing is re-run or re-sent.
 */
export function Replay({
  records: given,
  title,
  known,
  show,
  follow,
  on_close,
}: {
  records: readonly HistoryRecord[];
  title: string;
  known: (path: string) => boolean;
  /** A file the user picked: selects and focuses it. */
  show: (path: string) => void;
  /** A file playback reached: points the camera at it without adding to navigation history. */
  follow: (path: string) => void;
  on_close: () => void;
}) {
  // The lines recorded when replay opened; later lines do not shift the steps underneath.
  const [records] = useState(() => [...given]);
  const [i, set_i] = useState(0);
  const [playing, set_playing] = useState(false);
  const [speed, set_speed] = useState<number>(SPEEDS[1]);
  const shown = useRef<string | null>(null);
  const last = records.length - 1;
  const step = Math.min(i, last);
  const current = records[step];

  useEffect(() => {
    if (!playing) return;
    if (step >= last) {
      set_playing(false);
      return;
    }
    const t = setTimeout(() => set_i(step + 1), step_delay(records, step, speed));
    return () => clearTimeout(t);
  }, [playing, step, last, records, speed]);

  // Follow the most recent file named so far; only move the camera when it changes.
  const fileStep = last_file(records, step);
  const file = fileStep >= 0 ? records[fileStep].path! : null;
  useEffect(() => {
    if (file && file !== shown.current && known(file)) {
      shown.current = file;
      follow(file);
    }
  }, [file, known, follow]);

  if (!current) return null;
  const files = named_files(records, step);
  return (
    <section className="replay" aria-label={`Replay of ${title}`}>
      <header className="replay__head">
        <strong>Replay · {title}</strong>
        <span className="muted">
          step {step + 1} of {records.length} · {new Date(current.at).toLocaleString()}
        </span>
        <button className="btn btn--ghost" onClick={on_close} aria-label="Close replay">
          ×
        </button>
      </header>
      <div className="replay__controls">
        <button className="btn" onClick={() => set_i(0)} disabled={step === 0} aria-label="First step">
          ⏮
        </button>
        <button className="btn" onClick={() => set_i(Math.max(0, step - 1))} disabled={step === 0} aria-label="Previous step">
          ◀
        </button>
        <button
          className="btn btn--primary"
          onClick={() => {
            if (step >= last) set_i(0);
            set_playing(!playing);
          }}
          aria-label={playing ? 'Pause' : 'Play'}
        >
          {playing ? '⏸' : '▶'}
        </button>
        <button className="btn" onClick={() => set_i(Math.min(last, step + 1))} disabled={step >= last} aria-label="Next step">
          ▶|
        </button>
        <label className="muted">
          speed{' '}
          <select value={speed} onChange={(e) => set_speed(Number(e.target.value))}>
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                {s}×
              </option>
            ))}
          </select>
        </label>
        <input
          type="range"
          min={0}
          max={last}
          value={step}
          aria-label="Replay position"
          onChange={(e) => {
            set_playing(false);
            set_i(Number(e.target.value));
          }}
        />
      </div>
      <ol className="console__log replay__log">
        {records.slice(Math.max(0, step - 5), step + 1).map((e, k, shownLines) => (
          <li
            key={`${step}-${k}`}
            className={`entry entry--${e.kind} entry--${e.speaker}${e.ok === false ? ' is-bad' : ''}${k === shownLines.length - 1 ? ' is-current' : ' entry--saved'}`}
          >
            <span className="entry__who">{sender(e)}</span>
            <span className="entry__text">{e.text}</span>
          </li>
        ))}
      </ol>
      {files.length > 0 && (
        <p className="replay__files">
          Files named so far:{' '}
          {files.slice(0, 8).map((p) =>
            known(p) ? (
              <button key={p} className="btn btn--ghost" onClick={() => show(p)} title="Show in space">
                {p}
              </button>
            ) : (
              <code key={p} title="Not in the current scene">
                {p}
              </code>
            ),
          )}
          {files.length > 8 ? ` · ${files.length - 8} more` : ''}
        </p>
      )}
      <p className="muted replay__note">
        Re-shows recorded console lines in order. Agents are not re-run, prompts are not re-sent and file contents are not reconstructed.
        Files are shown as they are now. Lines recorded after replay opened are not included.
      </p>
    </section>
  );
}
