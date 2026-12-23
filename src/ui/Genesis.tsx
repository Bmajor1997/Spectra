import { useEffect, useMemo, useState } from 'react';
import Editor, { DiffEditor } from '@monaco-editor/react';
import { bridge, type GenesisRecord } from '../bridge';
import { attribute, shown, useGenesis } from '../state/genesis';
import { useSpectra } from '../state/store';
import { usePageTitle } from '../state/views';
import { useShell } from '../state/shell';
import { useWatch } from '../state/watch';
import { EDITOR_OPTIONS, languageFor } from './SourcePanel';

const VERB: Record<GenesisRecord['kind'], string> = {
  created: 'Created',
  modified: 'Changed',
  renamed: 'Renamed',
  deleted: 'Deleted',
};

const time = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The time, with the date when it was not today (history from earlier launches). */
const when = (ms: number) =>
  new Date(ms).toDateString() === new Date().toDateString()
    ? time(ms)
    : `${new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time(ms)}`;

/** Changes seen in the same walk, newest walk first. */
function groups(records: readonly GenesisRecord[]): GenesisRecord[][] {
  const out: GenesisRecord[][] = [];
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    const last = out.at(-1);
    if (last && last[0].at === r.at) last.push(r);
    else out.push([r]);
  }
  return out;
}

const NO_EARLIER =
  'No earlier text to compare: Spectra keeps a file’s text only from changes it sees while running, never for binary files or files over 512 KiB, and this file is not in the last commit as text.';

/** Why a version's text is gone, when no note says otherwise. */
const DROPPED =
  'dropped to stay within the size limit, or not saved from an earlier launch because it looked like it held a credential';

type Text = { text: string | null; label: string };

/** The text before and after a change, from kept versions or the last commit. */
function useTexts(repoId: string, r: GenesisRecord | undefined): { before: Text; after: Text } | null {
  const [texts, setTexts] = useState<{ seq: number; before: Text; after: Text } | null>(null);
  useEffect(() => {
    if (!r || r.dir) return;
    let live = true;
    const version = (id: number | null) => (id === null ? Promise.resolve(null) : bridge.genesisVersion(repoId, id));
    // A version can be dropped to stay within the memory budget: say so.
    const kept = async (id: number | null, none: string, label: string): Promise<Text> => {
      if (id === null) return { text: null, label: none };
      const text = await version(id);
      return text === null ? { text: null, label: 'No longer kept' } : { text, label };
    };
    void (async () => {
      const after: Text =
        r.kind === 'deleted' ? { text: '', label: 'Deleted' } : await kept(r.version, r.note ?? 'Not kept', 'After');
      let before: Text;
      if (r.kind === 'created') before = { text: '', label: 'New file' };
      else if (r.previous !== null) before = await kept(r.previous, 'Not kept', 'Before (seen earlier)');
      else {
        const committed = await bridge.genesisCommitted(repoId, r.from ?? r.path);
        before =
          committed === null ? { text: null, label: 'Not seen before' } : { text: committed, label: 'Last commit' };
      }
      if (live) setTexts({ seq: r.seq, before, after });
    })();
    return () => {
      live = false;
    };
  }, [repoId, r]);
  return r && texts?.seq === r.seq ? texts : null;
}

function Detail({ repoId, r, who }: { repoId: string; r: GenesisRecord; who: string | null }) {
  const [compare, setCompare] = useState(true);
  const texts = useTexts(repoId, r);
  const model = useSpectra((s) => s.model);
  const index = model?.byPath.get(r.path);
  const open = () => {
    if (index === undefined) return;
    useShell.getState().go('explorer');
    void useSpectra.getState().openSource(index, (id, path) => bridge.readSource(id, path));
  };
  return (
    <section className="genesis__detail" aria-label={`${VERB[r.kind]} ${r.path}`}>
      <header className="genesis__detail-head">
        <div className="genesis__detail-title">
          <span className={`genesis__kind genesis__kind--${r.kind}`}>{VERB[r.kind]}</span>
          <span className="genesis__path" title={r.path}>
            {r.from ? `${r.from} → ` : ''}
            {r.path}
            {r.dir ? '/' : ''}
          </span>
        </div>
        <div className="genesis__meta">
          {when(r.at)} · {who ?? 'Not reported by an agent Spectra sees'}
          {!r.dir && r.kind !== 'deleted' && ` · ${r.size.toLocaleString()} bytes`}
        </div>
        {!r.dir && (
          <div className="genesis__actions">
            <div className="segmented" role="group" aria-label="Show">
              <button
                className={`segmented__btn${compare ? ' is-on' : ''}`}
                aria-pressed={compare}
                onClick={() => setCompare(true)}
              >
                Compare
              </button>
              <button
                className={`segmented__btn${compare ? '' : ' is-on'}`}
                aria-pressed={!compare}
                onClick={() => setCompare(false)}
              >
                Text
              </button>
            </div>
            {index !== undefined && r.kind !== 'deleted' && (
              <button className="btn" onClick={open} title="Open the file as it is now, in a source panel">
                Open current file
              </button>
            )}
          </div>
        )}
      </header>
      {r.dir ? (
        <p className="genesis__msg">A folder. Its files appear as their own changes.</p>
      ) : !texts ? (
        <p className="genesis__msg">Loading…</p>
      ) : compare ? (
        <>
          <p className="genesis__labels">
            {texts.before.label} → {texts.after.label}
          </p>
          {texts.before.text === null || texts.after.text === null ? (
            <p className="genesis__msg">
              {texts.after.text === null ? `No text kept for this version (${r.note ?? DROPPED}).` : NO_EARLIER}
            </p>
          ) : (
            <div className="genesis__editor">
              <DiffEditor
                original={texts.before.text}
                modified={texts.after.text}
                language={languageFor(r.path)}
                theme="spectra-obsidian"
                options={{ ...EDITOR_OPTIONS, readOnly: true, renderSideBySide: true }}
              />
            </div>
          )}
        </>
      ) : (
        <div className="genesis__editor">
          {r.kind === 'deleted' ? (
            texts.before.text === null ? (
              <p className="genesis__msg">{NO_EARLIER}</p>
            ) : (
              <Editor
                value={texts.before.text}
                language={languageFor(r.path)}
                theme="spectra-obsidian"
                options={{ ...EDITOR_OPTIONS, readOnly: true }}
              />
            )
          ) : texts.after.text === null ? (
            <p className="genesis__msg">No text kept ({r.note ?? DROPPED}).</p>
          ) : (
            <Editor
              value={texts.after.text}
              language={languageFor(r.path)}
              theme="spectra-obsidian"
              options={{ ...EDITOR_OPTIONS, readOnly: true }}
            />
          )}
        </div>
      )}
    </section>
  );
}

export default function GenesisPage() {
  const title = usePageTitle('Editor Genesis');
  const repoId = useSpectra((s) => s.repoId);
  const repo = useGenesis((s) => (repoId ? s.repos[repoId] : undefined));
  const touches = useGenesis((s) => (repoId ? s.touches[repoId] : undefined));
  const selected = useGenesis((s) => s.selected);
  const error = useGenesis((s) => s.error);
  const watch = useWatch((s) => s.state);
  const [filter, setFilter] = useState('');
  const [clearError, setClearError] = useState<string | null>(null);
  const { records, waiting } = shown(repo);
  const paused = repo?.pausedAt != null;
  const visible = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? records.filter((r) => (r.path + ' ' + (r.from ?? '')).toLowerCase().includes(f)) : records;
  }, [records, filter]);
  if (!repoId) return null;
  const g = useGenesis.getState();
  // Live: the newest file change is shown as it happens. Paused or chosen: the chosen one.
  const current =
    (selected !== null ? records.find((r) => r.seq === selected) : undefined) ??
    [...records].reverse().find((r) => !r.dir);
  const who = (r: GenesisRecord) => attribute(r, touches ?? []);
  const o = repo?.overview;
  return (
    <section className="page genesis" aria-label="Editor Genesis">
      <header className="page__head">
        <h1 className="page__title">{title}</h1>
        <p className="page__lead">
          Files and folders as they are created, changed, renamed and deleted in this repository, while Spectra runs.
        </p>
        <details className="how page__lead">
          <summary>How this works, and what is saved</summary>
          {watch === 'on'
            ? 'The operating system reports changes here, and Spectra then reads the repository with the explorer’s rules (.gitignore and the default exclusions). It also reads it every 15 s in case a change was missed.'
            : `The operating system is not watching this repository for Spectra, so Spectra reads it every ${((o?.intervalMs ?? 1500) / 1000).toFixed(1)} s with the explorer’s rules (.gitignore and the default exclusions).`}{' '}
          {o?.saving === false
            ? 'Versions are kept in memory only, for this launch.'
            : 'Changes and file versions are saved on this device, readable by your user account only, and shown again when you reopen the repository: up to 5,000 changes and 16 MiB of text, without text that looks like it holds a credential. Changes made while Spectra is closed are not recorded.'}
        </details>
      </header>
      <div className="genesis__bar" role="toolbar" aria-label="Live view">
        <span className={`genesis__state${paused ? '' : ' genesis__state--live'}`} role="status">
          {paused ? `Paused${waiting ? ` · ${waiting} new ${waiting === 1 ? 'change' : 'changes'}` : ''}` : 'Live'}
        </span>
        {paused ? (
          <button className="btn btn--primary" onClick={() => g.live(repoId)}>
            Return to Live
          </button>
        ) : (
          <button className="btn" onClick={() => g.pause(repoId)}>
            Pause
          </button>
        )}
        <input
          className="genesis__filter"
          type="search"
          placeholder="Filter by path"
          aria-label="Filter changes by path"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {o?.saving && (
          <button
            className="btn"
            onClick={() => {
              setClearError(null);
              bridge.genesisClear(repoId).then(
                () => g.cleared(repoId),
                (e: unknown) => {
                  const m = e instanceof Error ? e.message : String(e);
                  if (m !== 'Cancelled') setClearError(`Not cleared: ${m}`);
                },
              );
            }}
            title="Delete this repository’s saved changes and versions, after you confirm"
          >
            Clear history…
          </button>
        )}
        <span className="genesis__watched">
          {clearError ? `${clearError} · ` : o?.savedError ? `${o.savedError} · ` : ''}
          {error
            ? error
            : o?.error
              ? `The last walk failed: ${o.error}`
              : o
                ? `${o.watched.toLocaleString()} entries watched${o.truncated ? ` · stopped at ${o.maxEntries.toLocaleString()}; changes beyond are not seen` : ''}`
                : 'Starting…'}
        </span>
      </div>
      <div className="genesis__body">
        <ol className="genesis__list" aria-label="Changes, newest first">
          {visible.length === 0 && (
            <li className="genesis__empty">
              {records.length
                ? 'No change matches the filter.'
                : 'No changes yet. Edit, create, rename or delete a file in this repository, or let an agent work, and it appears here.'}
            </li>
          )}
          {groups(visible).map((group) => (
            <li key={group[0].seq} className="genesis__group">
              <div className="genesis__when">
                {when(group[0].at)}
                {o && group[0].seq <= o.restoredThrough && ' · earlier launch'}
                {group.length > 1 && ` · ${group.length} changes`}
              </div>
              <ul>
                {group.map((r) => (
                  <li key={r.seq}>
                    <button
                      className={`genesis__item${current?.seq === r.seq ? ' is-current' : ''}`}
                      aria-current={current?.seq === r.seq ? 'true' : undefined}
                      onClick={() => {
                        // Inspecting history holds the view still.
                        if (!paused) g.pause(repoId);
                        g.select(r.seq);
                      }}
                    >
                      <span className={`genesis__kind genesis__kind--${r.kind}`}>{VERB[r.kind]}</span>
                      <span className="genesis__path" title={r.from ? `${r.from} → ${r.path}` : r.path}>
                        {r.path}
                        {r.dir ? '/' : ''}
                      </span>
                      {r.from && <span className="genesis__who">from {r.from}</span>}
                      {who(r) && <span className="genesis__who">{who(r)}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
        {current ? (
          <Detail repoId={repoId} r={current} who={who(current)} />
        ) : (
          <section className="genesis__detail">
            <p className="genesis__msg">The newest changed file is shown here as it changes.</p>
          </section>
        )}
      </div>
    </section>
  );
}
