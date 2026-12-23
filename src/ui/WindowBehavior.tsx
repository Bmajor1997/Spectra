import { useEffect, useState } from 'react';
import { bridge, type WindowBehavior } from '../bridge';

/**
 * What the window's close and minimize buttons do (desktop only). Quit and
 * taskbar are the defaults; the tray choices are offered only when Spectra's
 * tray icon exists, since a hidden window needs a way back.
 */
export function WindowBehaviorSettings() {
  const [b, setB] = useState<WindowBehavior | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    bridge
      .windowBehavior()
      .then((v) => live && setB(v))
      .catch(() => live && setB(null));
    return () => {
      live = false;
    };
  }, []);
  if (!b) return null;
  const save = (choice: Pick<WindowBehavior, 'onClose' | 'onMinimize'>) => {
    setError(null);
    bridge
      .setWindowBehavior(choice)
      .then(setB)
      .catch((e) => setError(String(e)));
  };
  const tray = b.trayAvailable;
  return (
    <fieldset className="field field--group wb">
      <legend>Window</legend>
      <label className="field">
        Close button
        <select
          value={b.onClose}
          onChange={(e) => save({ onClose: e.target.value as WindowBehavior['onClose'], onMinimize: b.onMinimize })}
        >
          <option value="quit">Quit Spectra (stops its agent runs)</option>
          <option value="tray" disabled={!tray}>
            Keep running in the tray
          </option>
        </select>
      </label>
      <label className="field">
        Minimize button
        <select
          value={b.onMinimize}
          onChange={(e) => save({ onClose: b.onClose, onMinimize: e.target.value as WindowBehavior['onMinimize'] })}
        >
          <option value="taskbar">Minimize to the taskbar</option>
          <option value="tray" disabled={!tray}>
            Hide in the tray
          </option>
        </select>
      </label>
      <p className="muted wb__note">
        {tray
          ? 'In the tray, agent runs keep going; its menu shows how many are active, and Show Spectra or Quit Spectra.'
          : `No system tray here${b.trayError ? ` (${b.trayError})` : ''}, so closing quits.`}
      </p>
      {error && (
        <p className="wb__error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
