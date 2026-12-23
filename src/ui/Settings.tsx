import { useState } from 'react';
import { bridge } from '../bridge';
import type { Density } from '../scene/detail';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { SetupGuideButton } from './Onboarding';
import { WindowBehaviorSettings } from './WindowBehavior';
import { DisplaySettings } from './DisplaySettings';
import { LayoutSettings } from './LayoutSettings';
import { UpdateSettings } from './UpdateSettings';

const DENSITIES: { id: Density; label: string }[] = [
  { id: 'sparse', label: 'Sparse' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'dense', label: 'Dense' },
];

type Section = 'general' | 'map' | 'motion' | 'layout' | 'windows' | 'updates';
const SECTIONS: { id: Section; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'map', label: 'Map' },
  { id: 'motion', label: 'Motion and contrast' },
  { id: 'layout', label: 'Layout' },
  { id: 'windows', label: 'Windows and displays' },
  { id: 'updates', label: 'Updates' },
];

/** View settings: a popover, or (`sheet`, the new layout) the same settings one section at a time. */
export function Settings({ onClose, sheet = false }: { onClose: () => void; sheet?: boolean }) {
  const prefs = useSpectra((s) => s.prefs);
  const set = useSpectra((s) => s.setPrefs);
  const views = useShell((s) => s.views);
  const setViews = useShell((s) => s.setViews);
  const [section, setSection] = useState<Section>('general');
  const shows = (s: Section) => !sheet || s === section;
  // This build cannot update itself, or has no window of its own: say so rather than show an empty section.
  const native = bridge.kind === 'tauri';
  return (
    <div
      className={`settings${sheet ? ' settings--sheet' : ''}`}
      role="dialog"
      aria-label={sheet ? 'Settings' : 'View settings'}
      aria-modal="false"
    >
      <div className="panel__head">
        <h2 className="panel__title panel__title--small">{sheet ? 'Settings' : 'View'}</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Close settings">
          ×
        </button>
      </div>
      {sheet && (
        <nav className="settings__nav" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              className="viewbar__tab"
              aria-current={s.id === section ? 'page' : undefined}
              onClick={() => setSection(s.id)}
            >
              {s.label}
            </button>
          ))}
        </nav>
      )}
      <div className="settings__body">
        {shows('general') && (
          <>
            <SetupGuideButton className="btn btn--ghost settings__guide" onOpen={onClose} />
            <label className="field">
              <input type="checkbox" checked={views} onChange={(e) => setViews(e.target.checked)} />
              New layout <span className="muted">(preview)</span>
            </label>
            <p className="settings__note">
              Four views beside a map that stays on screen. Everything in the current layout is still there; turn this
              off to go back.
            </p>
          </>
        )}
        {shows('motion') && (
          <>
            <label className="field">
              <input
                type="checkbox"
                checked={prefs.reducedMotion}
                onChange={(e) => set({ reducedMotion: e.target.checked })}
              />
              Reduced motion
            </label>
            <label className="field">
              <input
                type="checkbox"
                checked={prefs.pauseAnimation}
                onChange={(e) => set({ pauseAnimation: e.target.checked })}
              />
              Pause visual animation <span className="muted">(agents keep working)</span>
            </label>
            <label className="field">
              <input type="checkbox" checked={prefs.highContrast} onChange={(e) => set({ highContrast: e.target.checked })} />
              High contrast
            </label>
          </>
        )}
        {shows('map') && (
          <>
            <label className="field">
              <input type="checkbox" checked={prefs.showLabels} onChange={(e) => set({ showLabels: e.target.checked })} />
              Labels
            </label>
            <fieldset className="field field--range field--group">
              <legend>Star density</legend>
              <div className="segmented">
                {DENSITIES.map((d) => (
                  <label key={d.id} className={`segmented__btn${prefs.density === d.id ? ' is-on' : ''}`}>
                    <input
                      type="radio"
                      name="density"
                      className="visually-hidden"
                      checked={prefs.density === d.id}
                      onChange={() => set({ density: d.id })}
                    />
                    {d.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="field field--range">
              Glow intensity
              <input
                type="range"
                min={0.3}
                max={1.6}
                step={0.05}
                value={prefs.glow}
                onChange={(e) => set({ glow: +e.target.value })}
              />
            </label>
            <label className="field field--range">
              Apparent star size
              <input
                type="range"
                min={0.6}
                max={1.8}
                step={0.05}
                value={prefs.starScale}
                onChange={(e) => set({ starScale: +e.target.value })}
              />
            </label>
          </>
        )}
        {shows('layout') && <LayoutSettings />}
        {shows('windows') && (
          <>
            <WindowBehaviorSettings />
            <DisplaySettings />
            {sheet && !native && <p className="muted">These need the Spectra desktop app.</p>}
          </>
        )}
        {shows('updates') && (
          <>
            <UpdateSettings />
            {sheet && !native && <p className="muted">Updates need the Spectra desktop app.</p>}
          </>
        )}
      </div>
    </div>
  );
}
