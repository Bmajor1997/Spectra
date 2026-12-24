import { useEffect, useMemo, useState } from 'react';
import { bridge } from '../bridge';
import type { PendingInfo } from '../guardian/center';
import {
  ANY,
  CATEGORIES,
  CATEGORY_LABEL,
  by_category,
  filter_notices,
  useNotifications,
  type Category,
  type Notice,
  type NoticeFilter,
} from '../state/notifications';
import { useSpectra } from '../state/store';
import { NotificationPrefs } from './NotificationPrefs';
import { go_to_notice } from './Notifications';

const format_time = (at: number) =>
  new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Waiting authorizations, read from Guardian while the caller is on screen. */
export function usePending() {
  const [pending, set_pending] = useState<PendingInfo[] | null>(null);
  useEffect(() => {
    if (bridge.kind !== 'tauri') return;
    let live = true;
    const read = async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const p = await invoke<PendingInfo[]>('guardian_pending');
        if (live) set_pending(p);
      } catch {
        if (live) set_pending(null);
      }
    };
    void read();
    const t = setInterval(() => void read(), 2000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return pending;
}

function NoticeRow({ n, here }: { n: Notice; here: boolean }) {
  const mark_read = useNotifications((s) => s.mark_read);
  return (
    <li className={`notice notice--${n.tone}${n.read ? '' : ' notice--unread'}`}>
      <span className="notice__dot" aria-hidden="true" />
      <div className="notice__text">
        <strong>
          {!n.read && <span className="nc-unread">Unread · </span>}
          {n.title}
          {(n.count ?? 1) > 1 && <span className="muted"> · {n.count} times</span>}
        </strong>
        {n.detail && <span className="muted">{n.detail}</span>}
        <span className="nc-meta">
          {CATEGORY_LABEL[n.category]}
          {n.earlier && ' · earlier launch'}
        </span>
      </div>
      <time className="muted">{format_time(n.at)}</time>
      <span className="nc-actions">
        {!n.read && (
          <button className="btn btn--ghost" onClick={() => mark_read(n.id)}>
            Mark read
          </button>
        )}
        {here ? (
          <button className="btn btn--ghost" onClick={() => go_to_notice(n)}>
            Show
          </button>
        ) : (
          <span className="muted" title="Open that repository to see it">
            other repository
          </span>
        )}
      </span>
    </li>
  );
}

/** The notification center (brief §31): every notice, this launch's and saved ones, with filters and preferences. */
export function NotificationCenter() {
  const items = useNotifications((s) => s.items);
  const unread = useNotifications((s) => s.unread);
  const mark_read = useNotifications((s) => s.mark_read);
  const clear_all = useNotifications((s) => s.clear_all);
  const saveError = useNotifications((s) => s.saveError);
  const repoId = useSpectra((s) => s.repoId);
  const pending = usePending();
  const [f, set_f] = useState<NoticeFilter>(ANY);
  const [grouped, set_grouped] = useState(false);
  const shown = useMemo(
    () => filter_notices(items, { ...f, repoId: f.repoId === null ? null : repoId }),
    [items, f, repoId],
  );
  const here = (n: Notice) => n.repoId === repoId || (!n.repoId && n.target.kind === 'guardian');

  return (
    <section className="page" aria-label="Notifications">
      <header className="page__head">
        <h1 className="page__title">Notifications</h1>
        <p className="page__lead">
          What needs you, from events Spectra observed or an agent reported.
        </p>
        <details className="how page__lead">
          <summary>How this works, and what is saved</summary>
          The latest 100 notices are kept on this device, readable by your account only, with text that looks like a
          credential withheld. Clear deletes them after a confirmation. Guardian&apos;s audit journal and the{' '}
          <b>Activity Timeline</b> keep the full record.
        </details>
        {saveError && (
          <p className="status-amber" role="status">
            Notifications are not being saved: {saveError}
          </p>
        )}
      </header>
      {!bridge.canRunAgents ? (
        <p className="muted">Notifications need the Spectra desktop app; this browser bridge has no native runtime.</p>
      ) : (
        <div className="nc">
          <div className="nc-main">
            <section className="nc-card" aria-label="Pending approvals">
              <h2 className="nc-h">Waiting for your approval</h2>
              {pending === null ? (
                <p className="muted">Guardian's pending approvals could not be read.</p>
              ) : pending.length === 0 ? (
                <p className="muted">Nothing is waiting. Guardian opens its own window when an approval is needed.</p>
              ) : (
                <ul className="nc-pending">
                  {pending.map((p, i) => (
                    <li key={i}>
                      <span className={`nc-risk nc-risk--${p.risk}`}>{p.risk}</span> {p.title}{' '}
                      <span className="muted">
                        · {p.initiator} · expires in {Math.max(0, Math.round(p.expiresInMs / 1000))} s
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <div className="nc-filters" role="search">
              <select
                className="tl-input"
                aria-label="Category"
                value={f.category}
                onChange={(e) => set_f({ ...f, category: e.target.value as Category | '' })}
              >
                <option value="">All categories</option>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABEL[c]}
                  </option>
                ))}
              </select>
              <label className="tl-check">
                <input
                  type="checkbox"
                  checked={f.unreadOnly}
                  onChange={(e) => set_f({ ...f, unreadOnly: e.target.checked })}
                />{' '}
                Unread only
              </label>
              <label className="tl-check">
                <input
                  type="checkbox"
                  checked={f.repoId !== null}
                  onChange={(e) => set_f({ ...f, repoId: e.target.checked ? '' : null })}
                />{' '}
                This repository
              </label>
              <label className="tl-check">
                <input type="checkbox" checked={grouped} onChange={(e) => set_grouped(e.target.checked)} /> Group by
                category
              </label>
              <span className="spacer" />
              <span className="muted">
                {unread} unread of {items.length}
              </span>
              <button className="btn btn--ghost" onClick={() => mark_read()} disabled={!unread}>
                Mark all read
              </button>
              <button
                className="btn btn--ghost"
                onClick={() => void clear_all().catch(() => {})}
                disabled={!items.length && !saveError}
              >
                Clear
              </button>
            </div>

            {shown.length === 0 ? (
              <p className="muted nc-empty">
                {items.length ? 'No notice matches these filters.' : 'Nothing has needed you yet.'}
              </p>
            ) : grouped ? (
              by_category(shown).map(([c, list]) => (
                <section key={c} className="nc-group" aria-label={CATEGORY_LABEL[c]}>
                  <h2 className="nc-h">
                    {CATEGORY_LABEL[c]} <span className="muted">{list.length}</span>
                  </h2>
                  <ol className="notices__list nc-list">
                    {list.map((n) => (
                      <NoticeRow key={n.id} n={n} here={here(n)} />
                    ))}
                  </ol>
                </section>
              ))
            ) : (
              <ol className="notices__list nc-list">
                {shown.map((n) => (
                  <NoticeRow key={n.id} n={n} here={here(n)} />
                ))}
              </ol>
            )}
          </div>

          <aside className="nc-card nc-prefs" aria-label="Notification preferences">
            <h2 className="nc-h">Preferences</h2>
            <NotificationPrefs />
          </aside>
        </div>
      )}
    </section>
  );
}
