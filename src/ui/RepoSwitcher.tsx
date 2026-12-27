import { useEffect, useMemo, useRef, useState } from 'react';
import { bridge, type LibraryItem, type OpenedRepository } from '../bridge';
import { useSpectra } from '../state/store';
import { shown_path } from './shownPath';

interface Props {
  /** Runs an open request through the app's latest-request guard. */
  on_open: (p: Promise<OpenedRepository | null>) => void;
}

function matches(item: { name: string; path: string }, q: string) {
  const s = q.trim().toLowerCase();
  return !s || item.name.toLowerCase().includes(s) || item.path.toLowerCase().includes(s);
}

/**
 * Repository switcher (top-left): favourites, recent repositories, other
 * worktrees of the open repository, and the native folder picker.
 */
export function RepoSwitcher({ on_open }: Props) {
  const model = useSpectra((s) => s.model);
  const repoId = useSpectra((s) => s.repoId);
  const [open, set_open] = useState(false);
  const [items, set_items] = useState<LibraryItem[]>([]);
  const [q, set_q] = useState('');
  const [error, set_error] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const refresh = () =>
    bridge
      .list_library()
      .then((l) => {
        set_items(l);
        set_error(null);
      })
      .catch((e) => set_error(String((e as Error).message ?? e)));

  useEffect(() => {
    if (!open) return;
    void refresh();
    set_q('');
    input.current?.focus();
    const on_down = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) set_open(false);
    };
    window.addEventListener('pointerdown', on_down);
    return () => window.removeEventListener('pointerdown', on_down);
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
    set_open(false);
    on_open(p);
  };

  const row = (i: LibraryItem) => {
    const current = i.key === repoId || i.path === currentRoot;
    return (
      <li key={i.key} className={`switcher__item${current ? ' is-current' : ''}`}>
        <button
          className="switcher__open"
          disabled={!i.available}
          aria-current={current ? 'true' : undefined}
          title={i.available ? shown_path(i.path) : `${shown_path(i.path)} — folder not found`}
          onClick={() => choose(bridge.open_library(i.key))}
        >
          <span className="switcher__name">{i.name}</span>
          <span className="switcher__path mono">{i.available ? shown_path(i.path) : 'folder not found'}</span>
        </button>
        <button
          className={`icon-btn switcher__fav${i.favorite ? ' is-on' : ''}`}
          aria-pressed={i.favorite}
          aria-label={i.favorite ? `Remove ${i.name} from favorites` : `Add ${i.name} to favorites`}
          title={i.favorite ? 'Unfavorite' : 'Favorite'}
          onClick={() => void bridge.set_favorite(i.key, !i.favorite).then(refresh, (e) => set_error(String(e)))}
        >
          {i.favorite ? '★' : '☆'}
        </button>
        {!current && (
          <button
            className="icon-btn"
            aria-label={`Remove ${i.name} from Spectra's list (the folder is not deleted)`}
            title="Remove from list (does not delete the folder)"
            onClick={() => void bridge.forget(i.key).then(refresh, (e) => set_error(String(e)))}
          >
            ×
          </button>
        )}
      </li>
    );
  };

  return (
    <div className="switcher" ref={root} onKeyDown={(e) => e.key === 'Escape' && set_open(false)}>
      <button
        className="switcher__toggle"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => set_open((v) => !v)}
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
            onChange={(e) => set_q(e.target.value)}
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
                      title={shown_path(w.path)}
                      onClick={() => choose(bridge.open_worktree(repoId, w.path))}
                    >
                      <span className="switcher__name">
                        {w.branch ?? (w.head ? `detached ${w.head.slice(0, 8)}` : 'worktree')}
                      </span>
                      <span className="switcher__path mono">{shown_path(w.path)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {bridge.canPick && (
            <button className="btn switcher__browse" onClick={() => choose(bridge.pick_repository())}>
              Open folder…
            </button>
          )}
        </div>
      )}
    </div>
  );
}
