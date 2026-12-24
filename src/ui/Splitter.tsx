import { useRef } from 'react';

interface Props {
  label: string;
  /** Current size of the panel this splitter resizes. */
  value: number;
  min: number;
  max: number;
  on_change: (size: number) => void;
  /**
   * Where that panel is: 'after' (to the right, the default), 'before' (to
   * the left) or 'below' (a horizontal splitter above a bottom panel).
   */
  panel?: 'after' | 'before' | 'below';
}

/**
 * Splitter that resizes one panel. Pointer drag and keyboard (arrow keys,
 * Shift for larger steps, Home/End) are both supported.
 */
export function Splitter({ label, value, min, max, on_change, panel = 'after' }: Props) {
  const drag = useRef<{ at: number; start: number } | null>(null);
  const set = (w: number) => on_change(Math.round(Math.max(min, Math.min(max, w))));
  const vertical = panel !== 'below';
  const end = () => {
    drag.current = null;
    document.body.classList.remove('is-resizing');
  };
  const pos = (e: { clientX: number; clientY: number }) => (vertical ? e.clientX : e.clientY);
  // Moving the pointer towards the panel shrinks it.
  const sign = panel === 'before' ? 1 : -1;
  return (
    <div
      className={vertical ? 'splitter' : 'splitter splitter--h'}
      role="separator"
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        drag.current = { at: pos(e), start: value };
        // Dragging must not select the text it passes over.
        e.preventDefault();
        document.body.classList.add('is-resizing');
      }}
      onPointerMove={(e) => {
        if (drag.current) set(drag.current.start + sign * (pos(e) - drag.current.at));
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 64 : 16;
        const grow = vertical ? (panel === 'before' ? 'ArrowRight' : 'ArrowLeft') : 'ArrowUp';
        const shrink = vertical ? (panel === 'before' ? 'ArrowLeft' : 'ArrowRight') : 'ArrowDown';
        if (e.key === grow) set(value + step);
        else if (e.key === shrink) set(value - step);
        else if (e.key === 'Home') set(max);
        else if (e.key === 'End') set(min);
        else return;
        e.preventDefault();
      }}
    />
  );
}
