import { useEffect, useMemo, useRef, useState } from 'react';
import { bridge, type LibraryItem, type OpenedRepository } from '../bridge';
import { useSpectra } from '../state/store';

interface Props {
  /** Runs an open request through the app's latest-request guard. */
  onOpen: (p: Promise<OpenedRepository | null>) => void;
}

function matches(item: { name: string; path: string }, q: string) {
  const s = q.trim().toLowerCase();
  return !s || item.name.toLowerCase().includes(s) || item.path.toLowerCase().includes(s);
}

/**
 * Repository switcher (top-left): favourites, recent repositories, other
 * worktrees of the open repository, and the native folder picker.
 */
export function RepoSwitcher({ onOpen }: Props) {
  const model = useSpectra((s) => s.model);
  const repoId = useSpectra((s) => s.repoId);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const refresh = () =>
    bridge
      .listLibrary()
      .then((l) => {
        setItems(l);
        setError(null);
      })
      .catch((e) => setError(String((e as Error).message ?? e)));

  useEffect(() => {
    if (!open) return;
    void refresh();
    setQ('');
    input.current?.focus();
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [open]);

  const repo = model?.scene.repo;
  const currentRoot = repo?.root ?? '';
  const worktrees = useMemo(
    () =>
      (repo?.worktrees ?? [])
        .filter((w) => !w.isCurrent)
        .filter((w) => matches({ name: w.branch ?? '', path: w.path }, q)),
    [repo, q],
  );
  const visible = items.filter((i) => matches(i, q));
  const favorites = visible.filter((i) => i.favorite);
  const recent = visible.filter((i) => !i.favorite);

  const choose = (p: Promise<OpenedRepository | null>) => {
    setOpen(false);
    onOpen(p);
  };

  const row = (i: LibraryItem) => {
    const current = i.key === repoId || i.path === currentRoot;
    return (
      <li key={i.key} className={`switcher__item${current ? ' is-current' : ''}`}>
        <button
          className="switcher__open"
          disabled={!i.available}
          aria-current={current ? 'true' : undefined}
          title={i.available ? i.path : `${i.path} — folder not found`}
          onClick={() => choose(bridge.openLibrary(i.key))}
        >
          <span className="switcher__name">{i.name}</span>
          <span className="switcher__path mono">{i.available ? i.path : 'folder not found'}</span>
        </button>
        <button
          className={`icon-btn switcher__fav${i.favorite ? ' is-on' : ''}`}
          aria-pressed={i.favorite}
          aria-label={i.favorite ? `Remove ${i.name} from favorites` : `Add ${i.name} to favorites`}
          title={i.favorite ? 'Unfavorite' : 'Favorite'}
          onClick={() => void bridge.setFavorite(i.key, !i.favorite).then(refresh, (e) => setError(String(e)))}
        >
          {i.favorite ? '★' : '☆'}
        </button>
        {!current && (
          <button
            className="icon-btn"
            aria-label={`Remove ${i.name} from Spectra's list (the folder is not deleted)`}
            title="Remove from list (does not delete the folder)"
            onClick={() => void bridge.forget(i.key).then(refresh, (e) => setError(String(e)))}
          >
            ×
          </button>
        )}
      </li>
    );
  };

  return (
    <div className="switcher" ref={root} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
      <button
        className="switcher__toggle"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="Switch repository"
      >
        <span className="brand__mark" aria-hidden="true" />
        <span className="switcher__current">{repo?.name ?? 'Spectra'}</span>
        <span aria-hidden="true" className="switcher__caret">
          ▾
        </span>
      </button>
      {open && (
        <div className="switcher__panel" role="dialog" aria-label="Switch repository">
          <input
            ref={input}
            className="search__input"
            placeholder="Find a repository"
            aria-label="Find a repository"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {error && (
            <p className="switcher__error" role="alert">
              {error}
            </p>
          )}
          {favorites.length > 0 && (
            <>
              <h3 className="switcher__heading">Favorites</h3>
              <ul className="switcher__list">{favorites.map(row)}</ul>
            </>
          )}
          <h3 className="switcher__heading">Recent</h3>
          {recent.length > 0 ? (
            <ul className="switcher__list">{recent.map(row)}</ul>
          ) : (
            <p className="switcher__empty">{q ? 'No matching repositories.' : 'Repositories you open appear here.'}</p>
          )}
          {worktrees.length > 0 && repoId && (
            <>
              <h3 className="switcher__heading">Other worktrees of {repo?.name}</h3>
              <ul className="switcher__list">
                {worktrees.map((w) => (
                  <li key={w.path} className="switcher__item">
                    <button
                      className="switcher__open"
                      title={w.path}
                      onClick={() => choose(bridge.openWorktree(repoId, w.path))}
                    >
                      <span className="switcher__name">
                        {w.branch ?? (w.head ? `detached ${w.head.slice(0, 8)}` : 'worktree')}
                      </span>
                      <span className="switcher__path mono">{w.path}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {bridge.canPick && (
            <button className="btn switcher__browse" onClick={() => choose(bridge.pickRepository())}>
              Open folder…
            </button>
          )}
        </div>
      )}
    </div>
  );
}
