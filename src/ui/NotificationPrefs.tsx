import { CATEGORIES, CATEGORY_LABEL, CRITICAL, useNotifications, type Category } from '../state/notifications';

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

/** Which notices are listed and shown on the desktop. In Notifications and in Settings. */
export function NotificationPrefs() {
  const prefs = useNotifications((s) => s.prefs);
  const set_pref = useNotifications((s) => s.set_pref);
  const desktop = useNotifications((s) => s.desktop);
  const set_desktop = useNotifications((s) => s.set_desktop);
  return (
    <>
      <label className="tl-check">
        <input type="checkbox" checked={desktop} onChange={(e) => set_desktop(e.target.checked)} /> Desktop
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
                  onChange={(e) => set_pref(c, { show: e.target.checked })}
                />
              </td>
              <td>
                <input
                  type="checkbox"
                  aria-label={`Desktop notifications for ${CATEGORY_LABEL[c]}`}
                  checked={prefs[c].desktop}
                  disabled={!desktop}
                  onChange={(e) => set_pref(c, { desktop: e.target.checked })}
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
    </>
  );
}
