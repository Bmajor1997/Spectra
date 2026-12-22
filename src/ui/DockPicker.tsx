import { useSpectra } from '../state/store';
import { DOCK_LABEL, DOCKS, type Dock } from './layout';

/** Where the agent console or Problems sits: floating over the view, or docked to an edge of it. */
export function DockPicker({ panel, label }: { panel: 'consoleDock' | 'problemsDock'; label: string }) {
  const dock = useSpectra((s) => s.prefs.panels[panel]);
  const set = (d: Dock) => {
    const s = useSpectra.getState();
    s.setPrefs({ panels: { ...s.prefs.panels, [panel]: d } });
  };
  return (
    <select
      className="dock-pick"
      value={dock}
      onChange={(e) => set(e.target.value as Dock)}
      aria-label={`${label} position`}
      title={`${label} position`}
    >
      {DOCKS.map((d) => (
        <option key={d} value={d}>
          {DOCK_LABEL[d]}
        </option>
      ))}
    </select>
  );
}
