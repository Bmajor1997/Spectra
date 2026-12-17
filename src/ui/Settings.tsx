import { useSpectra } from '../state/store';

export function Settings({ onClose }: { onClose: () => void }) {
  const prefs = useSpectra((s) => s.prefs);
  const set = useSpectra((s) => s.setPrefs);
  return (
    <div className="settings" role="dialog" aria-label="View settings" aria-modal="false">
      <header className="panel__head">
        <h2 className="panel__title panel__title--small">View</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Close settings">
          ×
        </button>
      </header>
      <label className="field">
        <input type="checkbox" checked={prefs.reducedMotion} onChange={(e) => set({ reducedMotion: e.target.checked })} />
        Reduced motion
      </label>
      <label className="field">
        <input type="checkbox" checked={prefs.pauseAnimation} onChange={(e) => set({ pauseAnimation: e.target.checked })} />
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
      <label className="field field--range">
        Glow intensity
        <input type="range" min={0.3} max={1.6} step={0.05} value={prefs.glow} onChange={(e) => set({ glow: +e.target.value })} />
      </label>
      <label className="field field--range">
        Apparent star size
        <input type="range" min={0.6} max={1.8} step={0.05} value={prefs.starScale} onChange={(e) => set({ starScale: +e.target.value })} />
      </label>
    </div>
  );
}
