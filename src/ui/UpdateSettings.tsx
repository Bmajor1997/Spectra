import { useEffect, useState } from 'react';
import { bridge, type AvailableUpdate, type UpdateInfo } from '../bridge';

type Phase =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'current' }
  | { kind: 'available'; update: AvailableUpdate }
  | { kind: 'installing'; update: AvailableUpdate }
  | { kind: 'error'; message: string; update?: AvailableUpdate };

const error_text = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Updates (desktop only). Spectra checks only when asked, and installs only
 * after a native confirmation while no agent run is active. A build without the
 * release key says so and offers nothing.
 */
export function UpdateSettings() {
  const [info, set_info] = useState<UpdateInfo | null>(null);
  const [phase, set_phase] = useState<Phase>({ kind: 'idle' });
  useEffect(() => {
    let live = true;
    bridge
      .update_info()
      .then((v) => live && set_info(v))
      .catch(() => live && set_info(null));
    return () => {
      live = false;
    };
  }, []);
  if (!info) return null;
  const check = () => {
    set_phase({ kind: 'checking' });
    bridge
      .check_update()
      .then((update) => set_phase(update ? { kind: 'available', update } : { kind: 'current' }))
      .catch((e) => set_phase({ kind: 'error', message: error_text(e) }));
  };
  const install = (update: AvailableUpdate) => {
    set_phase({ kind: 'installing', update });
    // On success Spectra restarts; it only comes back here on a refusal or failure.
    bridge.install_update().catch((e) => {
      const m = error_text(e);
      // A refusal (agent runs, unsaved editor edits) or a cancel keeps the
      // offer; a failed download or check uses it up, so check again.
      const kept =
        m === 'Cancelled' ||
        m.startsWith('Agent runs or checks') ||
        m.startsWith('An agent run or check') ||
        m.includes('unsaved changes in the editor');
      if (m === 'Cancelled') set_phase({ kind: 'available', update });
      else set_phase(kept ? { kind: 'error', message: m, update } : { kind: 'error', message: m });
    });
  };
  const update = phase.kind === 'available' || phase.kind === 'error' ? phase.update : undefined;
  return (
    <fieldset className="field field--group updates">
      <legend>Updates</legend>
      <p className="muted">
        Spectra {info.current}.{' '}
        {info.configured
          ? `Updates come from ${info.source ?? 'the release server'}, signed with Spectra's release key, and are checked only when you ask.`
          : 'This build has no release key, so it cannot update itself. Install a newer package instead.'}
      </p>
      {info.configured && (
        <>
          <button
            className="btn btn--ghost"
            onClick={check}
            disabled={phase.kind === 'checking' || phase.kind === 'installing'}
          >
            {phase.kind === 'checking' ? 'Checking…' : 'Check for updates'}
          </button>
          <p className="muted" role="status" aria-live="polite">
            {phase.kind === 'current' && 'Spectra is up to date.'}
            {phase.kind === 'installing' && `Confirm in the dialog to install Spectra ${phase.update.version}…`}
          </p>
          {phase.kind === 'error' && <p className="status-amber">{phase.message}</p>}
          {update && (
            <div className="updates__found">
              <strong>
                Spectra {update.version} is available{update.date ? ` (${update.date})` : ''}.
              </strong>
              {update.notes && <p className="updates__notes">{update.notes}</p>}
              <button className="btn" onClick={() => install(update)}>
                Install and restart
              </button>
              <p className="muted">
                Asks first. Refused while agent runs or checks are active, since installing closes Spectra and ends
                them.
              </p>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}
