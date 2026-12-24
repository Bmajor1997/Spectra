import type { VizMode } from '../scene/detail';
import { useSpectra } from '../state/store';

const MODES: { id: VizMode; label: string; hint: string }[] = [
  { id: 'universe', label: 'Universe', hint: 'Structure only; folders stay closed as you zoom' },
  { id: 'focus', label: 'Nearby', hint: 'Folders open as you approach; the focused area stands out' },
  { id: 'detail', label: 'Full detail', hint: 'Every file star is shown' },
];

/** Visualization mode (remembered per repository). */
export function ModeSwitch() {
  const mode = useSpectra((s) => s.mode);
  const set_mode = useSpectra((s) => s.set_mode);
  return (
    <div className="segmented" role="radiogroup" aria-label="Visualization mode">
      <span className="segmented__caption" aria-hidden="true">
        Stars
      </span>
      {MODES.map((m) => (
        <button
          key={m.id}
          role="radio"
          aria-checked={mode === m.id}
          className={`segmented__btn${mode === m.id ? ' is-on' : ''}`}
          title={m.hint}
          onClick={() => set_mode(m.id)}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}
