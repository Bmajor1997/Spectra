import { useSpectra } from '../state/store';
import { OPERATING, isOperating } from './operating';

/** Operating mode (overall layout); a compact select inside the compact monitor. */
export function OperatingSwitch() {
  const op = useSpectra((s) => s.prefs.operating);
  const onTop = useSpectra((s) => s.prefs.alwaysOnTop);
  const setPrefs = useSpectra((s) => s.setPrefs);
  if (op === 'compact') {
    return (
      <>
        <button
          className={`btn btn--ghost${onTop ? ' is-on' : ''}`}
          aria-pressed={onTop}
          onClick={() => setPrefs({ alwaysOnTop: !onTop })}
          title="Keep the compact monitor above other windows"
        >
          {onTop ? 'On top ✓' : 'On top'}
        </button>
        <select
          className="op-select"
          value={op}
          aria-label="Operating mode"
          onChange={(e) => isOperating(e.target.value) && setPrefs({ operating: e.target.value })}
        >
          {OPERATING.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </>
    );
  }
  return (
    <div className="segmented" role="radiogroup" aria-label="Operating mode">
      <span className="segmented__caption" aria-hidden="true">
        Layout
      </span>
      {OPERATING.map((o) => (
        <button
          key={o.id}
          role="radio"
          aria-checked={op === o.id}
          className={`segmented__btn${op === o.id ? ' is-on' : ''}`}
          title={o.hint}
          onClick={() => setPrefs({ operating: o.id })}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
