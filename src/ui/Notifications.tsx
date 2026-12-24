import { bridge } from '../bridge';
import { useAgents } from '../state/agents';
import { useCenter } from '../guardian/center';
import { useDiagnostics } from '../state/diagnostics';
import { critical_unread, useNotifications, type Notice } from '../state/notifications';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { surfaces } from './operating';

const notice_time = (n: Notice) =>
  n.earlier
    ? new Date(n.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : new Date(n.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Go where a notice points, and mark it read. */
export function go_to_notice(n: Notice) {
  useNotifications.getState().set_open(false);
  useNotifications.getState().mark_read(n.id);
  // Ambient and Compact hide the console and Problems: switch to Workspace so the destination shows.
  const spectra = useSpectra.getState();
  if (!surfaces(spectra.prefs.operating).overlays) spectra.set_prefs({ operating: 'workspace' });
  if (n.target.kind === 'problems') {
    // Problems shows over Live Explorer only: leave a page or Communication first.
    const shell = useShell.getState();
    if (surfaces(useSpectra.getState().prefs.operating).navigation && shell.workspace !== 'explorer')
      shell.go('explorer');
    useDiagnostics.getState().set_panel(true);
  } else if (n.target.kind === 'guardian') {
    // Workspace (set above) has navigation, so the Guardian page can show.
    useCenter.getState().go(n.target.section, n.target.incident, n.at);
    useShell.getState().go('guardian');
  } else if (n.target.kind === 'mission') useShell.getState().go('mission');
  else useAgents.getState().open_session(n.target.agent, n.target.slot);
}

/** Notices, newest first, each with where it leads. */
export function NoticeList({ items, repoId }: { items: Notice[]; repoId: string | null }) {
  return (
    <ol className="notices__list">
      {items.map((n) => (
        <li key={n.id} className={`notice notice--${n.tone}${n.read ? '' : ' notice--unread'}`}>
          <span className="notice__dot" aria-hidden="true" />
          <div className="notice__text">
            <strong>
              {n.title}
              {(n.count ?? 1) > 1 && <span className="muted"> · {n.count} times</span>}
            </strong>
            {n.detail && <span className="muted">{n.detail}</span>}
            {n.earlier && <span className="muted">Earlier launch</span>}
          </div>
          <time className="muted">{notice_time(n)}</time>
          {/* Guardian notices that name no repository open the security center for the open one. */}
          {n.repoId === repoId || (n.target.kind === 'guardian' && !n.repoId) ? (
            <button className="btn btn--ghost" onClick={() => go_to_notice(n)}>
              Show
            </button>
          ) : (
            <span className="muted" title="Open that repository to see it">
              other repository
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

/** Status bar button and panel listing notices, this launch's and saved ones (hidden until there is one). */
export function Notifications() {
  const items = useNotifications((s) => s.items);
  const unread = useNotifications((s) => s.unread);
  const open = useNotifications((s) => s.open);
  const set_open = useNotifications((s) => s.set_open);
  const clear_all = useNotifications((s) => s.clear_all);
  const mark_read = useNotifications((s) => s.mark_read);
  const critical = useNotifications((s) => critical_unread(s.items));
  const desktop = useNotifications((s) => s.desktop);
  const set_desktop = useNotifications((s) => s.set_desktop);
  const repoId = useSpectra((s) => s.repoId);
  // The status bar is crowded: the button appears once something has finished.
  if (!items.length && !open) return null;
  return (
    <>
      <button
        className={`btn btn--ghost${unread ? ' is-live' : ''}${critical ? ' notices-critical' : ''}`}
        onClick={() => set_open(!open)}
        aria-expanded={open}
        aria-label={
          critical
            ? `Security · ${critical} critical, notifications, ${unread} unread`
            : `Notifications${unread ? ` · ${unread} unread` : ''}`
        }
      >
        {critical ? `Security · ${critical}` : `Notifications${unread ? ` · ${unread}` : ''}`}
      </button>
      {open && (
        <section className="notices" role="dialog" aria-label="Notifications">
          <header className="notices__head">
            <h2 className="panel__title panel__title--small">Notifications</h2>
            <span className="muted">{bridge.canSaveNotices ? 'saved on this device' : 'this launch'}</span>
            <span className="spacer" />
            {bridge.canRunAgents && (
              <label
                className="notices__desktop"
                title="Show finished runs, checks and Guardian incidents as system notifications while Spectra is in the background"
              >
                <input type="checkbox" checked={desktop} onChange={(e) => set_desktop(e.target.checked)} /> Desktop
              </label>
            )}
            {unread > 0 && (
              <button className="btn btn--ghost" onClick={() => mark_read()}>
                Mark all read
              </button>
            )}
            {items.length > 0 && (
              <button className="btn btn--ghost" onClick={() => void clear_all().catch(() => {})}>
                Clear
              </button>
            )}
            <button className="icon-btn" onClick={() => set_open(false)} aria-label="Close notifications">
              ×
            </button>
          </header>
          {items.length === 0 ? (
            <p className="notices__empty">Finished agent runs and checks, and Guardian incidents, appear here.</p>
          ) : (
            <NoticeList items={items} repoId={repoId} />
          )}
          <footer className="notices__foot">
            <button
              className="btn btn--ghost"
              onClick={() => {
                set_open(false);
                // Ambient and Compact have no sidebar: switch to Workspace so the page shows.
                const spectra = useSpectra.getState();
                if (!surfaces(spectra.prefs.operating).navigation) spectra.set_prefs({ operating: 'workspace' });
                useShell.getState().go('notifications');
              }}
            >
              Notification center and preferences
            </button>
          </footer>
        </section>
      )}
    </>
  );
}
