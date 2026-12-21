import { bridge } from '../bridge';
import { useAgents } from '../state/agents';
import { useDiagnostics } from '../state/diagnostics';
import { useNotifications, type Notice } from '../state/notifications';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { surfaces } from './operating';

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function show(n: Notice) {
  useNotifications.getState().setOpen(false);
  // Ambient and Compact hide the console and Problems: switch to Workspace so the destination shows.
  const spectra = useSpectra.getState();
  if (!surfaces(spectra.prefs.operating).overlays) spectra.setPrefs({ operating: 'workspace' });
  if (n.target.kind === 'problems') {
    // Problems shows over Live Explorer only: leave a page or Communication first.
    const shell = useShell.getState();
    if (surfaces(useSpectra.getState().prefs.operating).navigation && shell.workspace !== 'explorer') shell.go('explorer');
    useDiagnostics.getState().setPanel(true);
  } else useAgents.getState().openSession(n.target.agent, n.target.slot);
}

/** Status bar button and panel listing what finished during this launch (hidden until the first notice). */
export function Notifications() {
  const items = useNotifications((s) => s.items);
  const unread = useNotifications((s) => s.unread);
  const open = useNotifications((s) => s.open);
  const setOpen = useNotifications((s) => s.setOpen);
  const clear = useNotifications((s) => s.clear);
  const desktop = useNotifications((s) => s.desktop);
  const setDesktop = useNotifications((s) => s.setDesktop);
  const repoId = useSpectra((s) => s.repoId);
  // The status bar is crowded: the button appears once something has finished.
  if (!items.length && !open) return null;
  return (
    <>
      <button
        className={`btn btn--ghost${unread ? ' is-live' : ''}`}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
      >
        Notifications{unread ? ` · ${unread}` : ''}
      </button>
      {open && (
        <section className="notices" role="dialog" aria-label="Notifications">
          <header className="notices__head">
            <h2 className="panel__title panel__title--small">Notifications</h2>
            <span className="muted">this launch</span>
            <span className="spacer" />
            {bridge.canRunAgents && (
              <label
                className="notices__desktop"
                title="Show finished runs and checks as system notifications while Spectra is in the background"
              >
                <input type="checkbox" checked={desktop} onChange={(e) => setDesktop(e.target.checked)} /> Desktop
              </label>
            )}
            {items.length > 0 && (
              <button className="btn btn--ghost" onClick={clear}>
                Clear
              </button>
            )}
            <button className="icon-btn" onClick={() => setOpen(false)} aria-label="Close notifications">
              ×
            </button>
          </header>
          {items.length === 0 ? (
            <p className="notices__empty">Finished agent runs and checks appear here.</p>
          ) : (
            <ol className="notices__list">
              {items.map((n) => (
                <li key={n.id} className={`notice notice--${n.tone}`}>
                  <span className="notice__dot" aria-hidden="true" />
                  <div className="notice__text">
                    <strong>{n.title}</strong>
                    {n.detail && <span className="muted">{n.detail}</span>}
                  </div>
                  <time className="muted">{time(n.at)}</time>
                  {n.repoId === repoId ? (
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
          )}
        </section>
      )}
    </>
  );
}
