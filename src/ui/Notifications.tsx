import { bridge } from '../bridge';
import { useAgents } from '../state/agents';
import { useCenter } from '../guardian/center';
import { useDiagnostics } from '../state/diagnostics';
import { criticalUnread, useNotifications, type Notice } from '../state/notifications';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { surfaces } from './operating';

const time = (n: Notice) =>
  n.earlier
    ? new Date(n.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : new Date(n.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Go where a notice points, and mark it read. */
export function show(n: Notice) {
  useNotifications.getState().setOpen(false);
  useNotifications.getState().markRead(n.id);
  // Ambient and Compact hide the console and Problems: switch to Workspace so the destination shows.
  const spectra = useSpectra.getState();
  if (!surfaces(spectra.prefs.operating).overlays) spectra.setPrefs({ operating: 'workspace' });
  if (n.target.kind === 'problems') {
    // Problems shows over Live Explorer only: leave a page or Communication first.
    const shell = useShell.getState();
    if (surfaces(useSpectra.getState().prefs.operating).navigation && shell.workspace !== 'explorer')
      shell.go('explorer');
    useDiagnostics.getState().setPanel(true);
  } else if (n.target.kind === 'guardian') {
    // Workspace (set above) has navigation, so the Guardian page can show.
    useCenter.getState().go(n.target.section, n.target.incident, n.at);
    useShell.getState().go('guardian');
  } else if (n.target.kind === 'mission') useShell.getState().go('mission');
  else useAgents.getState().openSession(n.target.agent, n.target.slot);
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
          <time className="muted">{time(n)}</time>
          {/* Guardian notices that name no repository open the security center for the open one. */}
          {n.repoId === repoId || (n.target.kind === 'guardian' && !n.repoId) ? (
            <button className="btn btn--ghost" onClick={() => show(n)}>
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
  const setOpen = useNotifications((s) => s.setOpen);
  const clearAll = useNotifications((s) => s.clearAll);
  const markRead = useNotifications((s) => s.markRead);
  const critical = useNotifications((s) => criticalUnread(s.items));
  const desktop = useNotifications((s) => s.desktop);
  const setDesktop = useNotifications((s) => s.setDesktop);
  const repoId = useSpectra((s) => s.repoId);
  // The status bar is crowded: the button appears once something has finished.
  if (!items.length && !open) return null;
  return (
    <>
      <button
        className={`btn btn--ghost${unread ? ' is-live' : ''}${critical ? ' notices-critical' : ''}`}
        onClick={() => setOpen(!open)}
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
                <input type="checkbox" checked={desktop} onChange={(e) => setDesktop(e.target.checked)} /> Desktop
              </label>
            )}
            {unread > 0 && (
              <button className="btn btn--ghost" onClick={() => markRead()}>
                Mark all read
              </button>
            )}
            {items.length > 0 && (
              <button className="btn btn--ghost" onClick={() => void clearAll().catch(() => {})}>
                Clear
              </button>
            )}
            <button className="icon-btn" onClick={() => setOpen(false)} aria-label="Close notifications">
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
                setOpen(false);
                // Ambient and Compact have no sidebar: switch to Workspace so the page shows.
                const spectra = useSpectra.getState();
                if (!surfaces(spectra.prefs.operating).navigation) spectra.setPrefs({ operating: 'workspace' });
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
