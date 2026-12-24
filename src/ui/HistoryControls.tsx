import { useState } from 'react';
import { useAgents } from '../state/agents';
import { useHistory } from '../state/history';

/** Whether conversations are saved, what that means, and deleting them. In Agents and in History. */
export function HistoryControls({ repoId, on_error }: { repoId: string; on_error?: (error: string | null) => void }) {
  const keep = useHistory((s) => s.enabled);
  const error = useHistory((s) => s.error);
  const [failed, set_failed] = useState<string | null>(null);
  const report = on_error ?? set_failed;
  return (
    <details className="console__integrations">
      <summary>
        History · {keep ? 'saved on this device' : 'not saved'}
        {error ? <span className="console__error"> · {error}</span> : null}
      </summary>
      <ul className="console__facts">
        <li>
          Spectra keeps what this console shows (prompts, agent messages, tools, files, commands and results) in its
          local app data, readable by your account only. Text that looks like a credential is withheld.
        </li>
        <li>
          Earlier lines are read only. They are not sent to agents, cannot be forwarded and do not resume a session.
        </li>
      </ul>
      <label className="field">
        <input type="checkbox" checked={keep} onChange={(e) => useHistory.getState().set_enabled(e.target.checked)} />{' '}
        Save conversations on this device
      </label>{' '}
      <button
        className="btn btn--ghost"
        onClick={() =>
          void useHistory
            .getState()
            .clear(repoId, useAgents.getState().conversations)
            .then(() => report(null))
            .catch((e) => report(String((e as Error).message ?? e)))
        }
      >
        Delete saved history for this repository
      </button>
      {failed && <p role="alert">{failed}</p>}
    </details>
  );
}
