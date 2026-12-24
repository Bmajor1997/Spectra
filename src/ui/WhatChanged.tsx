import { useEffect, useMemo, useState } from 'react';
import { DiffEditor } from '@monaco-editor/react';
import { bridge } from '../bridge';
import { likely_author, useGenesis } from '../state/genesis';
import { useSpectra } from '../state/store';
import { DIFF_NAMES, DROPPED, NO_EARLIER, useTexts, VERB, format_when } from './changeTexts';
import { EDITOR_OPTIONS, language_for } from './SourcePanel';

const LISTED = 30;

/** An open file against its last commit, or one of the changes Spectra saw to it: when, who and what. */
export default function WhatChanged({ repoId, path, text }: { repoId: string; path: string; text: string }) {
  const all = useGenesis((s) => s.repos[repoId]?.records);
  const touches = useGenesis((s) => s.touches[repoId]);
  const changes = useMemo(
    () => (all ?? []).filter((r) => !r.dir && (r.path === path || r.from === path)).slice(-LISTED).reverse(),
    [all, path],
  );
  const [chosen, choose] = useState<number | null>(null);
  const r = changes.find((c) => c.seq === chosen);
  const texts = useTexts(repoId, r);
  // Undefined: still being read. Read again after a commit, and when the file on screen changes.
  const head = useSpectra((s) => s.model?.scene.repo.head);
  const [committed, set_committed] = useState<string | null | undefined>();
  useEffect(() => {
    let live = true;
    bridge.genesis_committed(repoId, path).then(
      (t) => live && set_committed(t),
      () => live && set_committed(null),
    );
    return () => {
      live = false;
    };
  }, [repoId, path, text, changes, head]);

  const pair = r
    ? texts && { before: texts.before.text, after: texts.after.text }
    : committed === undefined
      ? null
      : { before: committed, after: text };
  const who = r && likely_author(r, touches ?? []);
  return (
    <div className="changed">
      <div className="changed__bar">
        <label>
          Compare{' '}
          <select
            className="tl-input"
            value={r?.seq ?? ''}
            onChange={(e) => choose(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">Now, with the last commit</option>
            {changes.map((c) => (
              <option key={c.seq} value={c.seq}>
                {VERB[c.kind]} {format_when(c.at)}
                {likely_author(c, touches ?? []) ? ` by ${likely_author(c, touches ?? [])}` : ''}
              </option>
            ))}
          </select>
        </label>
        <span className="muted" role="status">
          {r
            ? `${who ?? 'Not reported by an agent Spectra sees'}${texts ? ` · ${texts.before.label} → ${texts.after.label}` : ''}`
            : pair && pair.before === pair.after
              ? 'The same as the last commit.'
              : changes.length
                ? `Last changed ${format_when(changes[0].at)}`
                : 'Spectra has seen no change to it.'}
        </span>
      </div>
      {!pair ? (
        <p className="source__msg">Loading…</p>
      ) : pair.before === null || pair.after === null ? (
        <p className="source__msg">
          {bridge.kind !== 'tauri'
            ? 'Comparing needs the Spectra desktop app.'
            : pair.after === null
              ? `No text kept for this version (${r?.note ?? DROPPED}).`
              : NO_EARLIER}
        </p>
      ) : (
        <div className="changed__diff">
          <DiffEditor
            original={pair.before}
            modified={pair.after}
            language={language_for(path)}
            theme="spectra-obsidian"
            options={{ ...EDITOR_OPTIONS, ...DIFF_NAMES, readOnly: true, renderSideBySide: false }}
          />
        </div>
      )}
    </div>
  );
}
