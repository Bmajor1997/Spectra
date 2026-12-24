import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { DOCK_LABEL, DOCKS, type Dock } from './layout';

/** Where the agent console or Problems sits: floating over the view, or docked to an edge of it. */
export function DockPicker({ panel, label }: { panel: 'consoleDock' | 'problemsDock'; label: string }) {
  const dock = useSpectra((s) => s.prefs.panels[panel]);
  // The new layout has no floating panels: there, that choice is a drawer under the map.
  const views = useShell((s) => s.views);
  const set = (d: Dock) => {
    const s = useSpectra.getState();
    s.set_prefs({ panels: { ...s.prefs.panels, [panel]: d } });
  };
  return (
    <select
      className="dock-pick"
      value={dock}
      onChange={(e) => set(e.target.value as Dock)}
      aria-label={`${label} position`}
      title={`${label} position`}
    >
      {DOCKS.filter((d) => !views || d !== 'bottom' || dock === 'bottom').map((d) => (
        <option key={d} value={d}>
          {views && d === 'float' ? 'Drawer' : DOCK_LABEL[d]}
        </option>
      ))}
    </select>
  );
}
