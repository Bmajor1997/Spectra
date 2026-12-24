import { useCallback, useEffect, useState } from 'react';
import { useSpectra } from '../state/store';
import {
  canDetach,
  display_label,
  displays_now,
  move_to_display,
  PANEL_NAME,
  PANELS,
  usePanels,
  type Displays,
} from '../state/panels';

/**
 * Windows and displays (brief §34): the connected displays as the system
 * reports them, which display each Spectra window is on, and controls to move
 * a window or open a panel in its own window. Desktop only.
 */
export function DisplaySettings() {
  const repoId = useSpectra((s) => s.repoId);
  const open = usePanels((s) => s.open);
  const [d, set_d] = useState<Displays | null>(null);
  const [error, set_error] = useState<string | null>(null);
  const load = useCallback(() => {
    displays_now()
      .then((x) => (set_d(x), set_error(null)))
      .catch((e: unknown) => set_error(String(e)));
  }, []);
  useEffect(() => {
    load();
    // Windows also move by the palette, a panel's own picker or the window manager.
    const t = setInterval(load, 3000);
    window.addEventListener('focus', load);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', load);
    };
  }, [load, open]);
  if (!canDetach) return null;
  const move = (label: string, index: number) =>
    move_to_display(label, index)
      .then(() => setTimeout(load, 300))
      .catch((e: unknown) => set_error(String(e)));
  return (
    <fieldset className="field field--group wb">
      <legend>Windows and displays</legend>
      {d && (
        <>
          <p className="muted wb__note">
            {d.displays.length === 1 ? 'One display is connected.' : `${d.displays.length} displays are connected.`}{' '}
            Spectra remembers where each window was and reopens it there while that display is connected.
          </p>
          <ul className="plain dsp">
            {d.windows.map((w) => (
              <li key={w.label} className="dsp__row">
                <span>{w.label === 'main' ? 'Main window' : w.title.replace(/^Spectra · /, '')}</span>
                <select
                  aria-label={`Display for ${w.label === 'main' ? 'the main window' : w.title}`}
                  value={w.display ?? ''}
                  disabled={d.displays.length < 2}
                  onChange={(e) => void move(w.label, Number(e.target.value))}
                >
                  {w.display === null && <option value="">None</option>}
                  {d.displays.map((x, i) => (
                    <option key={i} value={i}>
                      {display_label(x, i)}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="dsp__open">
        {PANELS.map((p) =>
          open.includes(p) ? (
            <button key={p} className="btn btn--ghost" onClick={() => usePanels.getState().attach(p)}>
              Bring {PANEL_NAME[p]} back
            </button>
          ) : (
            <button
              key={p}
              className="btn btn--ghost"
              disabled={!repoId}
              onClick={() => repoId && usePanels.getState().detach(p, repoId)}
            >
              Open {PANEL_NAME[p]} in its own window
            </button>
          ),
        )}
      </div>
      {error && (
        <p className="wb__error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
