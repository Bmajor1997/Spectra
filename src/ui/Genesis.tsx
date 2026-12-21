import { useState } from 'react';
import { participant } from '../agents/participants';
import { diffLines, previousText, useGenesis, visible, type Change } from '../state/genesis';
import { useSpectra } from '../state/store';

const KIND: Record<Change['kind'], string> = { created: 'new', modified: 'edit', deleted: 'gone' };

function Detail({ change, changes }: { change: Change; changes: readonly Change[] }) {
  const [full, setFull] = useState(false);
  const model = useSpectra((s) => s.model);
  const repoId = useSpectra((s) => s.repoId);
  const here = repoId === change.repoId && model?.byPath.get(change.path);
  const prev = previousText(changes, change);
  const earlier = typeof prev === 'object' ? prev.text : null;
  const diff = !full && change.text !== null && earlier !== null ? diffLines(earlier, change.text) : null;
  const show = () => {
    const s = useSpectra.getState();
    const i = s.model?.byPath.get(change.path);
    if (i === undefined) return;
    s.select(i);
    s.focusNode(i);
  };
  return (
    <div className="genesis__detail">
      <header>
        <strong>{change.path}</strong>
        <span className="muted">
          {' '}
          · {change.kind} {change.folder ? 'folder' : 'file'} · {new Date(change.at).toLocaleTimeString()} ·{' '}
          {change.by ? `reported by ${participant(change.by.agent, change.by.slot)}` : 'not attributed'}
        </span>
      </header>
      <div className="genesis__actions">
        {here !== undefined && here !== false && (
          <button className="btn" onClick={show}>
            Open
          </button>
        )}
        {change.text !== null && earlier !== null && (
          <button className="btn btn--ghost" onClick={() => setFull(!full)}>
            {full ? 'Show changes' : 'Show full text'}
          </button>
        )}
      </div>
      {change.note && <p className="muted">{change.note}.</p>}
      {change.kind === 'deleted' && !change.folder && <p className="muted">Removed from the working tree.</p>}
      {change.text !== null && (prev === undefined || prev === 'missing') && change.kind === 'modified' && (
        <p className="muted">
          {prev === 'missing' ? 'The earlier version’s text was not captured' : 'No earlier version was captured during this launch'}; this
          is the text after the change.
        </p>
      )}
      {prev === 'deleted' && change.text !== null && <p className="muted">Created again after it was removed.</p>}
      {diff ? (
        <pre className="genesis__text">
          {diff.map((l, i) => (
            <span key={i} className={`genesis__${l.kind}`}>
              {l.kind === 'add' ? '+ ' : l.kind === 'del' ? '- ' : '  '}
              {l.text}
              {'\n'}
            </span>
          ))}
        </pre>
      ) : (
        change.text !== null && (
          <>
            {!full && earlier !== null && <p className="muted">Too large to compare here.</p>}
            <pre className="genesis__text">{change.text}</pre>
          </>
        )
      )}
    </div>
  );
}

/** Status bar button and live change feed (desktop watcher only). */
export function Genesis() {
  const open = useGenesis((s) => s.open);
  const changes = useGenesis((s) => s.changes);
  const pausedAt = useGenesis((s) => s.pausedAt);
  const selected = useGenesis((s) => s.selected);
  const { setOpen, setPaused, select, clear } = useGenesis.getState();
  const repoId = useSpectra((s) => s.repoId);
  const unnamed = useGenesis((s) => (repoId ? (s.unnamed[repoId] ?? 0) : 0));
  const mine = changes.filter((c) => c.repoId === repoId);
  const shown = visible(mine, pausedAt);
  const missed = mine.length - shown.length;
  const current = shown.find((c) => c.id === selected) ?? shown[0];
  return (
    <>
      <button
        className={`btn btn--ghost${pausedAt === null && mine.length ? ' is-live' : ''}`}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        Genesis{mine.length ? ` · ${mine.length}` : ''}
      </button>
      {open && (
        <section className="genesis" aria-label="Editor Genesis: live file changes">
          <header className="genesis__head">
            <strong>Editor Genesis</strong>
            <span className={pausedAt === null ? 'status-live' : 'status-amber'}>
              {pausedAt === null ? '● Live' : `Paused${missed ? ` · ${missed} new` : ''}`}
            </span>
            {pausedAt === null ? (
              <button className="btn" onClick={() => setPaused(true)}>
                Pause
              </button>
            ) : (
              <button className="btn btn--primary" onClick={() => setPaused(false)}>
                Return to Live
              </button>
            )}
            <button className="btn btn--ghost" onClick={clear} disabled={!changes.length && !unnamed}>
              Clear
            </button>
            <button className="btn btn--ghost" onClick={() => setOpen(false)} aria-label="Close Editor Genesis">
              ×
            </button>
          </header>
          {unnamed > 0 && (
            <p className="muted genesis__gap">
              Large bursts reported {unnamed} more changed {unnamed === 1 ? 'path' : 'paths'} without names. New and removed files among
              them are listed; edits to those files are not.
            </p>
          )}
          {shown.length === 0 ? (
            <p className="muted genesis__empty">
              Files and folders created, edited or removed in this repository appear here as they happen, with the text captured at each
              change. Changes are kept for this launch only.
            </p>
          ) : (
            <div className="genesis__body">
              <ol className="genesis__list">
                {shown.map((c) => (
                  <li key={c.id}>
                    <button className={`genesis__item${c === current ? ' is-on' : ''}`} onClick={() => select(c.id)}>
                      <span className={`genesis__kind genesis__kind--${c.kind}`}>{KIND[c.kind]}</span>
                      <span className="genesis__path">
                        {c.path}
                        {c.folder ? '/' : ''}
                      </span>
                      <span className="muted">{c.by ? participant(c.by.agent, c.by.slot) : ''}</span>
                    </button>
                  </li>
                ))}
              </ol>
              {current && <Detail key={current.id} change={current} changes={mine} />}
            </div>
          )}
          <p className="muted genesis__note">
            From the desktop file watcher. A change is attributed only when an agent&apos;s own console reported writing the same path in
            the previous 15 seconds. Captured text stays in memory for this launch.
          </p>
        </section>
      )}
    </>
  );
}
