import { useRef } from 'react';

interface Props {
  label: string;
  /** Current width of the panel to the right of this splitter. */
  value: number;
  min: number;
  max: number;
  onChange: (width: number) => void;
}

/**
 * Vertical splitter that resizes the panel on its right. Pointer drag and
 * keyboard (←/→, Shift for larger steps, Home/End) are both supported.
 */
export function Splitter({ label, value, min, max, onChange }: Props) {
  const drag = useRef<{ x: number; start: number } | null>(null);
  const set = (w: number) => onChange(Math.round(Math.max(min, Math.min(max, w))));
  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, start: value };
      }}
      onPointerMove={(e) => {
        if (drag.current) set(drag.current.start - (e.clientX - drag.current.x));
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 64 : 16;
        if (e.key === 'ArrowLeft') set(value + step);
        else if (e.key === 'ArrowRight') set(value - step);
        else if (e.key === 'Home') set(max);
        else if (e.key === 'End') set(min);
        else return;
        e.preventDefault();
      }}
    />
  );
}
