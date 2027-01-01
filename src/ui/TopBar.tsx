import { CiIndicator } from './Checks';
import { bridge, type OpenedRepository } from '../bridge';
import { useSpectra } from '../state/store';
import { usePalette } from './palette';
import { RepoSwitcher } from './RepoSwitcher';

export function Breadcrumbs() {
  const model = useSpectra((s) => s.model)!;
  const focus = useSpectra((s) => s.focus);
  const selected = useSpectra((s) => s.selected);
  const focus_node = useSpectra((s) => s.focus_node);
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
              onClick={() => focus_node(i)}
            >
              <span className="crumb__name">{model.nodes[i].name}</span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** The one way in to search: files, text, agents, conversations, assignments, incidents and commands. */
export function SearchBox() {
  const open = usePalette((s) => s.scope !== null);
  return (
    <button
      className="search search__open"
      aria-haspopup="dialog"
      aria-expanded={open}
      title="Search files, text, agents and commands (/ or Ctrl+K)"
      onClick={() => usePalette.getState().show('all')}
    >
      <span className="search__hint">Search files, text, agents, commands</span> <kbd aria-hidden="true">/</kbd>
    </button>
  );
}

/** Back, forward, the whole repository, and commands. */
export function NavButtons({ on_commands }: { on_commands: () => void }) {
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
        onClick={on_commands}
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
  on_open_repository: (p: Promise<OpenedRepository | null>) => void;
  inspectorOpen: boolean;
  on_toggle_inspector: () => void;
  on_commands: () => void;
}

export function TopBar({ tools, on_open_repository, inspectorOpen, on_toggle_inspector, on_commands }: TopBarProps) {
  const model = useSpectra((s) => s.model)!;
  const { repo } = model.scene;
  return (
    <header className="topbar">
      <RepoSwitcher on_open={on_open_repository} />
      <NavButtons on_commands={on_commands} />
      <Breadcrumbs />
      {tools && <SearchBox />}
      {tools && (
        <div className="repo-meta">
          {bridge.kind === 'web' ? (
            <span className="chip chip--muted" title={repo.head ?? undefined}>Public source snapshot</span>
          ) : repo.isGit ? (
            <span className="chip" title={`${repo.branch ?? 'detached'}${repo.head ? ` · ${repo.head}` : ''}`}>
              <span className="chip__label">branch</span>{' '}
              <span className="chip__value">{repo.branch ?? 'detached'}</span>
            </span>
          ) : (
            <span className="chip chip--muted">not a git repository</span>
          )}
          <CiIndicator />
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
            onClick={on_toggle_inspector}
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
