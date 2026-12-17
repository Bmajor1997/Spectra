import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { bridge, type RepoChoice } from './bridge';
import { Viewport } from './render/Viewport';
import { useSpectra } from './state/store';
import { Inspector } from './ui/Inspector';
import { Settings } from './ui/Settings';
import { TopBar } from './ui/TopBar';

const SourcePanel = lazy(() => import('./ui/SourcePanel'));

function Welcome({ onOpen, error, choices, onChoose }: { onOpen: () => void; error: string | null; choices: RepoChoice[]; onChoose: (id: string) => void }) {
  return (
    <main className="welcome">
      <div className="welcome__mark" aria-hidden="true" />
      <h1>Spectra</h1>
      <p className="welcome__tag">Intelligence in motion.</p>
      {bridge.kind === 'tauri' && (
        <button className="btn btn--primary" onClick={onOpen}>
          Open repository…
        </button>
      )}
      {choices.length > 0 && (
        <ul className="welcome__list">
          {choices.map((c) => (
            <li key={c.id}>
              <button className="btn" onClick={() => onChoose(c.id)}>
                {c.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </main>
  );
}

export default function App() {
  const model = useSpectra((s) => s.model);
  const repoId = useSpectra((s) => s.repoId);
  const loading = useSpectra((s) => s.loading);
  const error = useSpectra((s) => s.error);
  const source = useSpectra((s) => s.source);
  const st = useSpectra.getState;
  const [fps, setFps] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [choices, setChoices] = useState<RepoChoice[]>([]);

  const run = useCallback(async (p: Promise<import('./bridge').OpenedRepository | null>) => {
    st().setLoading(true);
    try {
      const r = await p;
      if (r) st().setRepository(r);
    } catch (e) {
      st().setError(String((e as Error).message ?? e));
    } finally {
      st().setLoading(false);
    }
  }, [st]);

  useEffect(() => {
    bridge.listRepositories().then(setChoices).catch(() => {});
    run(bridge.openInitial());
  }, [run]);

  const openSource = useCallback(async (index: number) => {
    const { model: m, repoId: id, setSource } = st();
    if (!m || !id) return;
    const path = m.nodes[index].path;
    setSource({ path, file: null, error: null, loading: true });
    try {
      const file = await bridge.readSource(id, path);
      if (st().source?.path === path) setSource({ path, file, error: null, loading: false });
    } catch (e) {
      setSource({ path, file: null, error: String((e as Error).message ?? e), loading: false });
    }
  }, [st]);

  // Clicking a file star opens its source; clicking a folder star explores it.
  const selected = useSpectra((s) => s.selected);
  const camera = useSpectra((s) => s.camera);
  useEffect(() => {
    if (!model || selected === null || camera?.kind !== 'focus') return;
    if (model.nodes[selected].kind === 'file' && camera.index === selected) openSource(selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera?.seq]);

  // Global keyboard navigation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = st();
      if (!s.model) return;
      const typing = (e.target as HTMLElement)?.closest('input, textarea, select, .monaco-editor');
      if (e.altKey && e.key === 'ArrowLeft') return e.preventDefault(), s.back();
      if (e.altKey && e.key === 'ArrowRight') return e.preventDefault(), s.forward();
      if (typing) return;
      const m = s.model;
      const cur = s.selected ?? s.focus;
      switch (e.key) {
        case 'Home':
          e.preventDefault();
          s.overview();
          break;
        case 'Escape':
          if (s.source) s.setSource(null);
          else s.select(null);
          break;
        case 'Backspace': {
          const p = m.nodes[s.focus].parent;
          if (p !== null) s.focusNode(p);
          break;
        }
        case 'Enter':
          if (s.selected !== null) {
            if (m.nodes[s.selected].kind === 'file') openSource(s.selected);
            else s.focusNode(s.selected);
          }
          break;
        case '[':
        case ']': {
          const parent = m.nodes[cur].parent;
          if (parent === null) break;
          const sib = m.nodes[parent].children;
          const k = sib.indexOf(cur);
          const next = sib[(k + (e.key === ']' ? 1 : sib.length - 1)) % sib.length];
          s.select(next);
          s.hover(next);
          break;
        }
        case 'f':
          if (s.selected !== null) s.focusNode(s.selected);
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [st, openSource]);

  if (!model) {
    return (
      <Welcome
        onOpen={() => run(bridge.pickRepository())}
        error={error}
        choices={choices}
        onChoose={(id) => run(bridge.openById(id))}
      />
    );
  }

  const { stats } = model.scene;
  return (
    <div className={`app${st().prefs.highContrast ? ' app--hc' : ''}`}>
      <TopBar onOpen={() => run(bridge.pickRepository())} canPick={bridge.kind === 'tauri'} />
      <div className={`workspace${source ? ' workspace--source' : ''}`}>
        <div className="stage">
          <Viewport key={repoId} model={model} onFps={setFps} />
          {loading && <div className="stage__loading">Indexing…</div>}
        </div>
        {source && (
          <Suspense fallback={<div className="source" />}>
            <SourcePanel />
          </Suspense>
        )}
        <Inspector onOpenSource={openSource} />
      </div>
      <footer className="statusbar" aria-label="Status">
        <span>
          {stats.dirs} folders · {stats.files} files · depth {stats.maxDepth}
          {stats.truncated && ' · truncated'}
        </span>
        {stats.changed > 0 && <span className="status-amber">{stats.changed} uncommitted</span>}
        <span className="muted">
          index {stats.indexMs.toFixed(0)} ms · layout {stats.layoutMs.toFixed(0)} ms
        </span>
        <span className="muted" aria-live="off">{fps ? `${fps.toFixed(0)} fps` : ''}</span>
        <span className="spacer" />
        {choices.length > 1 && (
          <select
            className="repo-select"
            aria-label="Development repository"
            value={repoId ?? ''}
            onChange={(e) => run(bridge.openById(e.target.value))}
          >
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <span className="muted">{bridge.kind === 'dev' ? 'browser dev bridge' : 'desktop'}</span>
        <button className="btn btn--ghost" onClick={() => setSettingsOpen((o) => !o)} aria-expanded={settingsOpen}>
          View
        </button>
      </footer>
      {settingsOpen && <Settings onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
