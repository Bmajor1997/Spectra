import { useState } from 'react';
import { useLayouts } from '../state/layouts';
import { useSpectra } from '../state/store';
import { DOCK_LABEL, DOCKS, type Dock, type PanelPrefs } from './layout';
import { OPERATING } from './operating';

const layout_label = (id: string) => OPERATING.find((o) => o.id === id)?.label ?? id;

/** Settings → Layout: panel docking, and named layouts to switch between. */
export function LayoutSettings() {
  const panels = useSpectra((s) => s.prefs.panels);
  const items = useLayouts((s) => s.items);
  const { save, apply, remove, reset } = useLayouts.getState();
  const [name, set_name] = useState('');
  const [message, set_message] = useState<string | null>(null);
  const set_panels = (p: Partial<PanelPrefs>) => {
    const s = useSpectra.getState();
    s.set_prefs({ panels: { ...s.prefs.panels, ...p } });
  };
  const dock_select = (key: 'consoleDock' | 'problemsDock', text: string) => (
    <label className="field">
      {text}
      <select value={panels[key]} onChange={(e) => set_panels({ [key]: e.target.value as Dock })}>
        {DOCKS.map((d) => (
          <option key={d} value={d}>
            {DOCK_LABEL[d]}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <fieldset className="field field--group wb ly">
      <legend>Layout</legend>
      <label className="field">
        Inspector
        <select
          value={panels.inspectorSide}
          onChange={(e) => set_panels({ inspectorSide: e.target.value === 'left' ? 'left' : 'right' })}
        >
          <option value="right">On the right</option>
          <option value="left">On the left</option>
        </select>
      </label>
      {dock_select('consoleDock', 'Agent console')}
      {dock_select('problemsDock', 'Problems')}
      <form
        className="ly__save"
        onSubmit={(e) => {
          e.preventDefault();
          const error = save(name);
          set_message(error ?? `Saved “${name.trim()}”.`);
          if (!error) set_name('');
        }}
      >
        <input
          value={name}
          onChange={(e) => set_name(e.target.value)}
          placeholder="Layout name"
          aria-label="Layout name"
          maxLength={60}
        />
        <button className="btn" type="submit" disabled={!name.trim()}>
          Save current
        </button>
      </form>
      {message && (
        <p className="muted wb__note" role="status">
          {message}
        </p>
      )}
      {items.length > 0 && (
        <ul className="ly__list" aria-label="Saved layouts">
          {items.map((l) => (
            <li key={l.name}>
              <span className="ly__name" title={`${layout_label(l.operating)} · inspector ${l.panels.inspectorSide}`}>
                {l.name}
              </span>
              <button className="btn btn--ghost" onClick={() => apply(l.name)}>
                Apply
              </button>
              <button
                className="btn btn--ghost"
                onClick={() => {
                  save(l.name);
                  set_message(`Updated “${l.name}” to the current layout.`);
                }}
                title="Replace with the current layout"
              >
                Update
              </button>
              <button className="icon-btn" onClick={() => remove(l.name)} aria-label={`Delete layout ${l.name}`}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <button className="btn btn--ghost ly__reset" onClick={reset}>
        Reset to the default layout
      </button>
    </fieldset>
  );
}
