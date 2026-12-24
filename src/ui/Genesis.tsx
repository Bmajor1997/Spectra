import { useMemo, useState } from 'react';
import Editor, { DiffEditor } from '@monaco-editor/react';
import { bridge, type GenesisRecord } from '../bridge';
import { likely_author, visible_records, useGenesis } from '../state/genesis';
import { useSpectra } from '../state/store';
import { usePageTitle } from '../state/views';
import { useShell } from '../state/shell';
import { useWatch } from '../state/watch';
import { DIFF_NAMES, DROPPED, NO_EARLIER, useTexts, VERB, format_when } from './changeTexts';
import { open_from_event } from './ContextMenu';
import { file_change_menu } from './menus';
import { EDITOR_OPTIONS, language_for } from './SourcePanel';

/** Changes seen in the same walk, newest walk first. */
function group_changes(records: readonly GenesisRecord[]): GenesisRecord[][] {
  const out: GenesisRecord[][] = [];
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    const last = out.at(-1);
    if (last && last[0].at === r.at) last.push(r);
    else out.push([r]);
  }
  return out;
}

function ChangeDetail({ repoId, r, who }: { repoId: string; r: GenesisRecord; who: string | null }) {
  const [compare, set_compare] = useState(true);
  const texts = useTexts(repoId, r);
  const model = useSpectra((s) => s.model);
  const index = model?.byPath.get(r.path);
  const open = () => {
    if (index === undefined) return;
    useShell.getState().go('explorer');
    void useSpectra.getState().open_source(index, (id, path) => bridge.read_source(id, path));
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
          {format_when(r.at)} · {who ?? 'Not reported by an agent Spectra sees'}
          {!r.dir && r.kind !== 'deleted' && ` · ${r.size.toLocaleString()} bytes`}
        </div>
        {!r.dir && (
          <div className="genesis__actions">
            <div className="segmented" role="group" aria-label="Show">
              <button
                className={`segmented__btn${compare ? ' is-on' : ''}`}
                aria-pressed={compare}
                onClick={() => set_compare(true)}
              >
                Compare
              </button>
              <button
                className={`segmented__btn${compare ? '' : ' is-on'}`}
                aria-pressed={!compare}
                onClick={() => set_compare(false)}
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
                language={language_for(r.path)}
                theme="spectra-obsidian"
                options={{ ...EDITOR_OPTIONS, ...DIFF_NAMES, readOnly: true, renderSideBySide: true }}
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
                language={language_for(r.path)}
                theme="spectra-obsidian"
                options={{ ...EDITOR_OPTIONS, readOnly: true }}
              />
            )
          ) : texts.after.text === null ? (
            <p className="genesis__msg">No text kept ({r.note ?? DROPPED}).</p>
          ) : (
            <Editor
              value={texts.after.text}
              language={language_for(r.path)}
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
  const [filter, set_filter] = useState('');
  const [clearError, set_clear_error] = useState<string | null>(null);
  const { records, waiting } = visible_records(repo);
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
  const who = (r: GenesisRecord) => likely_author(r, touches ?? []);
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
          onChange={(e) => set_filter(e.target.value)}
        />
        {o?.saving && (
          <button
            className="btn"
            onClick={() => {
              set_clear_error(null);
              void g.clear(repoId).then(set_clear_error);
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
          {group_changes(visible).map((group) => (
            <li key={group[0].seq} className="genesis__group">
              <div className="genesis__when">
                {format_when(group[0].at)}
                {o && group[0].seq <= o.restoredThrough && ' · earlier launch'}
                {group.length > 1 && ` · ${group.length} changes`}
              </div>
              <ul>
                {group.map((r) => (
                  <li key={r.seq}>
                    <button
                      className={`genesis__item${current?.seq === r.seq ? ' is-current' : ''}`}
                      aria-current={current?.seq === r.seq ? 'true' : undefined}
                      data-ctx
                      onContextMenu={(e) => open_from_event(e, r.path, file_change_menu(r.path))}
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
          <ChangeDetail repoId={repoId} r={current} who={who(current)} />
        ) : (
          <section className="genesis__detail">
            <p className="genesis__msg">The newest changed file is shown here as it changes.</p>
          </section>
        )}
      </div>
    </section>
  );
}
