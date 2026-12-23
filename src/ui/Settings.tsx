import type { Density } from '../scene/detail';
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

export function Settings({ onClose }: { onClose: () => void }) {
  const prefs = useSpectra((s) => s.prefs);
  const set = useSpectra((s) => s.setPrefs);
  return (
    <div className="settings" role="dialog" aria-label="View settings" aria-modal="false">
      <div className="panel__head">
        <h2 className="panel__title panel__title--small">View</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Close settings">
          ×
        </button>
      </div>
      <SetupGuideButton className="btn btn--ghost settings__guide" onOpen={onClose} />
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
        <input type="checkbox" checked={prefs.showLabels} onChange={(e) => set({ showLabels: e.target.checked })} />
        Labels
      </label>
      <label className="field">
        <input type="checkbox" checked={prefs.highContrast} onChange={(e) => set({ highContrast: e.target.checked })} />
        High contrast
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
      <LayoutSettings />
      <WindowBehaviorSettings />
      <DisplaySettings />
      <UpdateSettings />
    </div>
  );
}
