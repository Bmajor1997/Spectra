import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { search } from '../scene/search';
import type { OpenedRepository } from '../bridge';
import { useSpectra } from '../state/store';
import { RepoSwitcher } from './RepoSwitcher';

function Highlight({ text, matches }: { text: string; matches: number[] }) {
  const set = new Set(matches);
  return <>{Array.from(text).map((ch, i) => (set.has(i) ? <mark key={i}>{ch}</mark> : <span key={i}>{ch}</span>))}</>;
}

export function Breadcrumbs() {
  const model = useSpectra((s) => s.model)!;
  const focus = useSpectra((s) => s.focus);
  const selected = useSpectra((s) => s.selected);
  const focusNode = useSpectra((s) => s.focusNode);
  const leaf = selected !== null && model.nodes[selected].kind === 'file' ? selected : focus;
  const trail = model.trail(leaf);
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <ol>
        {trail.map((i, k) => (
          <li key={i}>
            <button
              className="crumb"
              aria-current={k === trail.length - 1 ? 'location' : undefined}
              title={model.nodes[i].name}
              onClick={() => focusNode(i)}
            >
              <span className="crumb__name">{model.nodes[i].name}</span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function SearchBox() {
  const model = useSpectra((s) => s.model)!;
  const focusNode = useSpectra((s) => s.focusNode);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => search(model.nodes, q, 12), [model, q]);
  // The top bar clips what overflows it, so the results are placed in the window, under the box.
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top: number; left: number; width: number } | null>(null);
  const open = hits.length > 0;
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = box.current?.getBoundingClientRect();
      if (r) setAt({ top: r.bottom + 6, left: r.left, width: r.width });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest('input, textarea, .monaco-editor');
      // Plain "/" only: Ctrl+/ is the shortcuts list.
      const slash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing;
      const ctrlP = (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'p';
      if (!e.defaultPrevented && (slash || ctrlP)) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const go = (i: number) => {
    focusNode(i);
    setQ('');
    input.current?.blur();
  };

  return (
    <div
      ref={box}
      className="search"
      role="combobox"
      aria-expanded={hits.length > 0}
      aria-haspopup="listbox"
      aria-owns={hits.length > 0 ? 'search-results' : undefined}
    >
      <input
        ref={input}
        className="search__input"
        placeholder="Search files and folders  /"
        aria-label="Search repository by file name or path"
        aria-controls={hits.length > 0 ? 'search-results' : undefined}
        aria-activedescendant={hits[active] ? `hit-${hits[active].index}` : undefined}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, hits.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' && hits[active]) {
            go(hits[active].index);
          } else if (e.key === 'Escape') {
            setQ('');
            input.current?.blur();
          }
        }}
      />
      {hits.length > 0 && (
        <ul id="search-results" className="search__results" role="listbox" style={at ?? undefined}>
          {hits.map((h, k) => (
            <li
              key={h.index}
              id={`hit-${h.index}`}
              role="option"
              aria-selected={k === active}
              className={k === active ? 'is-active' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                go(h.index);
              }}
            >
              <span className={`dot dot--${model.nodes[h.index].kind}`} aria-hidden="true" />
              <span className="search__path">
                <Highlight text={model.nodes[h.index].path} matches={h.matches} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Back, forward, the whole repository, and commands. */
export function NavButtons({ onCommands }: { onCommands: () => void }) {
  const history = useSpectra((s) => s.history);
  useSpectra((s) => s.historyVersion);
  const back = useSpectra((s) => s.back);
  const forward = useSpectra((s) => s.forward);
  const overview = useSpectra((s) => s.overview);
  return (
    <div className="nav-buttons">
      <button
        className="icon-btn"
        onClick={back}
        disabled={!history?.canBack}
        aria-label="Back (Alt+Left)"
        title="Back (Alt+←)"
      >
        ‹
      </button>
      <button
        className="icon-btn"
        onClick={forward}
        disabled={!history?.canForward}
        aria-label="Forward (Alt+Right)"
        title="Forward (Alt+→)"
      >
        ›
      </button>
      <button className="icon-btn" onClick={overview} aria-label="Repository overview (Home)" title="Overview (Home)">
        ◎
      </button>
      <button
        className="icon-btn"
        onClick={onCommands}
        aria-label="Command palette and search (Ctrl+K)"
        title="Commands and search (Ctrl+K)"
      >
        ⌘
      </button>
    </div>
  );
}

interface TopBarProps {
  /** Search, branch chips and the inspector toggle (hidden in Ambient and Compact). */
  tools: boolean;
  onOpenRepository: (p: Promise<OpenedRepository | null>) => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onCommands: () => void;
}

export function TopBar({ tools, onOpenRepository, inspectorOpen, onToggleInspector, onCommands }: TopBarProps) {
  const model = useSpectra((s) => s.model)!;
  const { repo } = model.scene;
  return (
    <header className="topbar">
      <RepoSwitcher onOpen={onOpenRepository} />
      <NavButtons onCommands={onCommands} />
      <Breadcrumbs />
      {tools && <SearchBox />}
      {tools && (
        <div className="repo-meta">
          {repo.isGit ? (
            <span className="chip" title={`${repo.branch ?? 'detached'}${repo.head ? ` · ${repo.head}` : ''}`}>
              <span className="chip__label">branch</span>{' '}
              <span className="chip__value">{repo.branch ?? 'detached'}</span>
            </span>
          ) : (
            <span className="chip chip--muted">not a git repository</span>
          )}
          {repo.worktrees.length > 1 && (
            <span
              className="chip chip--worktrees"
              title={repo.worktrees.map((w) => `${w.branch ?? '?'} — ${w.path}`).join('\n')}
            >
              <span className="chip__label">worktrees</span> {repo.worktrees.length}
            </span>
          )}
          <button
            className={`icon-btn${inspectorOpen ? ' is-on' : ''}`}
            onClick={onToggleInspector}
            aria-pressed={inspectorOpen}
            aria-label={inspectorOpen ? 'Hide inspector panel' : 'Show inspector panel'}
            title={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
          >
            ▥
          </button>
        </div>
      )}
    </header>
  );
}
