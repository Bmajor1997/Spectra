import { guardianAlerts, useGuardianReport } from '../state/guardian';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { surfaces } from './operating';

/** Stop, quarantine and lost supervision, said in every workspace and layout until they are over. */
export function GuardianBanner({ repoId }: { repoId: string | null }) {
  const { report, available, error } = useGuardianReport(repoId);
  const open = useShell((s) => s.workspace === 'guardian');
  const alerts = guardianAlerts(report, available, error);
  return (
    <div className="guardian-banners" role="status">
      {alerts.map((a) => (
        <div key={a.text} className={`guardian-banner guardian-banner--${a.tone}`}>
          <span className="guardian-banner__mark" aria-hidden="true">
            {a.tone === 'error' ? '■' : '▲'}
          </span>
          <span>{a.text}</span>
          {!open && (
            <button
              className="btn"
              onClick={() => {
                // Ambient and Compact have no workspaces: Guardian opens in the full layout.
                const s = useSpectra.getState();
                if (!surfaces(s.prefs.operating).navigation) s.setPrefs({ operating: 'workspace' });
                useShell.getState().go('guardian');
              }}
            >
              Open Guardian
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
