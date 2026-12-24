import { useAgents } from '../state/agents';
import { guardian_alerts, refresh_guardian, useGuardianReport } from '../state/guardian';
import { open_guardian } from './menus';
import { useShell } from '../state/shell';

/** Stop, quarantine and lost supervision, said in every workspace and layout until they are over. */
export function GuardianBanner({ repoId }: { repoId: string | null }) {
  const { report, available, error } = useGuardianReport(repoId);
  const open = useShell((s) => s.workspace === 'guardian');
  const alerts = guardian_alerts(report, available, error);
  return (
    <div className="guardian-banners" role="status">
      {alerts.map((a) => (
        <div key={a.text} className={`guardian-banner guardian-banner--${a.tone}`}>
          <span className="guardian-banner__mark" aria-hidden="true">
            {a.tone === 'error' ? '■' : '▲'}
          </span>
          <span>{a.text}</span>
          {a.running?.map((r) => (
            <button
              key={r.run}
              className="btn"
              title={`${r.id} is quarantined and its run #${r.run} has not ended yet`}
              onClick={() => void useAgents.getState().stop(r.run).finally(refresh_guardian)}
            >
              Stop {r.id}
            </button>
          ))}
          {(!open || a.incident) && (
            <button
              className="btn"
              // Ambient and Compact have no workspaces: Guardian opens in the full layout.
              onClick={() => (a.incident ? open_guardian('Threats and Incidents', a.incident) : open_guardian())}
            >
              {a.incident ? 'Show the incident' : 'Open Guardian'}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
