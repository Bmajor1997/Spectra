import { useEffect, useMemo, useState } from 'react';
import { bridge } from '../bridge';
import type { PendingInfo } from '../guardian/center';
import {
  ANY,
  CATEGORIES,
  CATEGORY_LABEL,
  CRITICAL,
  byCategory,
  filterNotices,
  useNotifications,
  type Category,
  type Notice,
  type NoticeFilter,
} from '../state/notifications';
import { useSpectra } from '../state/store';
import { show } from './Notifications';

const time = (at: number) =>
  new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Where each category's notices come from, shown beside its preferences. */
const SOURCE: Record<Category, string> = {
  agent: 'A managed agent run finished, failed or was stopped.',
  assignment: 'An assignment was marked complete on the Assignment Board. Completion is not verification.',
  assistance:
    "An agent was not permitted to use a tool (Claude Code's own report at the end of a run) or asked for permission.",
  test: 'A verification check that runs tests failed.',
  build: 'A build or type check failed.',
  check: 'Any other verification check finished.',
  resolution: 'A check passes again after failing, or an assignment verification was accepted.',
  security: 'Guardian refused a request, refused to share an excerpt, or saw a file touched outside an assignment.',
  incident: 'Guardian held a message, or an agent reported a write during a read-only run.',
  quarantine: 'Guardian quarantined an agent and stopped its runs.',
  runtime: "A stop signal was not confirmed, or Spectra lost contact with Guardian's activity feed.",
  resource: 'A launch was refused because the concurrent run ceiling was reached.',
};

/** Waiting authorizations, read from Guardian while the caller is on screen. */
export function usePending() {
  const [pending, setPending] = useState<PendingInfo[] | null>(null);
  useEffect(() => {
    if (bridge.kind !== 'tauri') return;
    let live = true;
    const read = async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const p = await invoke<PendingInfo[]>('guardian_pending');
        if (live) setPending(p);
      } catch {
        if (live) setPending(null);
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

function Row({ n, here }: { n: Notice; here: boolean }) {
  const markRead = useNotifications((s) => s.markRead);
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
      <time className="muted">{time(n.at)}</time>
      <span className="nc-actions">
        {!n.read && (
          <button className="btn btn--ghost" onClick={() => markRead(n.id)}>
            Mark read
          </button>
        )}
        {here ? (
          <button className="btn btn--ghost" onClick={() => show(n)}>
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
  const markRead = useNotifications((s) => s.markRead);
  const clearAll = useNotifications((s) => s.clearAll);
  const saveError = useNotifications((s) => s.saveError);
  const prefs = useNotifications((s) => s.prefs);
  const setPref = useNotifications((s) => s.setPref);
  const desktop = useNotifications((s) => s.desktop);
  const setDesktop = useNotifications((s) => s.setDesktop);
  const repoId = useSpectra((s) => s.repoId);
  const pending = usePending();
  const [f, setF] = useState<NoticeFilter>(ANY);
  const [grouped, setGrouped] = useState(false);
  const shown = useMemo(
    () => filterNotices(items, { ...f, repoId: f.repoId === null ? null : repoId }),
    [items, f, repoId],
  );
  const here = (n: Notice) => n.repoId === repoId || (!n.repoId && n.target.kind === 'guardian');

  return (
    <section className="page" aria-label="Notifications">
      <header className="page__head">
        <h1 className="page__title">Notifications</h1>
        <p className="page__lead">
          What needs you, from events Spectra observed or an agent reported. The latest 100 notices are kept on this
          device, readable by your account only, with text that looks like a credential withheld; Clear deletes them
          after a confirmation. Guardian&apos;s audit journal and the <b>Activity Timeline</b> keep the full record.
        </p>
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
                onChange={(e) => setF({ ...f, category: e.target.value as Category | '' })}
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
                  onChange={(e) => setF({ ...f, unreadOnly: e.target.checked })}
                />{' '}
                Unread only
              </label>
              <label className="tl-check">
                <input
                  type="checkbox"
                  checked={f.repoId !== null}
                  onChange={(e) => setF({ ...f, repoId: e.target.checked ? '' : null })}
                />{' '}
                This repository
              </label>
              <label className="tl-check">
                <input type="checkbox" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} /> Group by
                category
              </label>
              <span className="spacer" />
              <span className="muted">
                {unread} unread of {items.length}
              </span>
              <button className="btn btn--ghost" onClick={() => markRead()} disabled={!unread}>
                Mark all read
              </button>
              <button
                className="btn btn--ghost"
                onClick={() => void clearAll().catch(() => {})}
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
              byCategory(shown).map(([c, list]) => (
                <section key={c} className="nc-group" aria-label={CATEGORY_LABEL[c]}>
                  <h2 className="nc-h">
                    {CATEGORY_LABEL[c]} <span className="muted">{list.length}</span>
                  </h2>
                  <ol className="notices__list nc-list">
                    {list.map((n) => (
                      <Row key={n.id} n={n} here={here(n)} />
                    ))}
                  </ol>
                </section>
              ))
            ) : (
              <ol className="notices__list nc-list">
                {shown.map((n) => (
                  <Row key={n.id} n={n} here={here(n)} />
                ))}
              </ol>
            )}
          </div>

          <aside className="nc-card nc-prefs" aria-label="Notification preferences">
            <h2 className="nc-h">Preferences</h2>
            <label className="tl-check">
              <input type="checkbox" checked={desktop} onChange={(e) => setDesktop(e.target.checked)} /> Desktop
              notifications while Spectra is in the background
            </label>
            <p className="muted nc-note">
              The operating system shows only the outcome, never commands, file paths or agent output. Its own settings
              can still silence Spectra.
            </p>
            <table className="nc-table">
              <thead>
                <tr>
                  <th scope="col">Category</th>
                  <th scope="col">List</th>
                  <th scope="col">Desktop</th>
                </tr>
              </thead>
              <tbody>
                {CATEGORIES.map((c) => (
                  <tr key={c}>
                    <th scope="row" title={SOURCE[c]}>
                      {CATEGORY_LABEL[c]}
                      <span className="nc-source">{SOURCE[c]}</span>
                    </th>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`List ${CATEGORY_LABEL[c]}`}
                        checked={prefs[c].show}
                        disabled={CRITICAL.has(c)}
                        title={CRITICAL.has(c) ? 'Critical security notices are always listed' : undefined}
                        onChange={(e) => setPref(c, { show: e.target.checked })}
                      />
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Desktop notifications for ${CATEGORY_LABEL[c]}`}
                        checked={prefs[c].desktop}
                        disabled={!desktop}
                        onChange={(e) => setPref(c, { desktop: e.target.checked })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted nc-note">
              Guardian incidents and quarantine are always listed, and in Compact and Ambient the status bar shows them
              as <b>Security</b> until read. <b>GitHub activity</b> is not available: this build does not read GitHub
              events.
            </p>
          </aside>
        </div>
      )}
    </section>
  );
}
