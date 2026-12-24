import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { create } from 'zustand';
import { open_from_event, type MenuItem } from '../../ui/ContextMenu';
import { core } from '../../theme';
import { taken } from '../Labels';

/** Pointed at, on the map or by its name, or focused with the keyboard: its card is open. */
export const useCore = create<{ hovered: string | null; focused: string | null }>(() => ({
  hovered: null,
  focused: null,
}));

const elements = new Map<string, HTMLElement>();
type Box = readonly [number, number, number, number];
/** Names placed this frame, with their place in the order: earlier ones keep theirs. */
const boxes = new Map<string, { rank: number; box: Box }>();
/** Where every core is on screen, so that names and other cores keep clear of it. */
export const spots = new Map<string, { x: number; y: number; r: number }>();
/** A name's size, measured again only when it says something else: measuring makes the browser lay out the page. */
const sizes = new WeakMap<HTMLElement, { says: string; w: number; h: number }>();
function size_of(el: HTMLElement, far: boolean) {
  const says = `${far}${el.textContent}`;
  let s = sizes.get(el);
  // Zero: not laid out yet.
  if (s?.says !== says || !s.w) sizes.set(el, (s = { says, w: el.offsetWidth, h: el.offsetHeight }));
  return s;
}
const overlaps = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

export function remove_tag(key: string) {
  boxes.delete(key);
  spots.delete(key);
  taken.delete(key);
  taken.delete(`${key} name`);
}

/**
 * Put a core's name under it, else beside or above it, wherever no core and no more important name is. With no room
 * anywhere it is left out, unless it `must` be read; the core and its card stay.
 */
export function place_tag(
  key: string,
  at: { x: number; y: number; r: number; seen: boolean; far: boolean; must: boolean; rank: number },
  size: { width: number; height: number },
) {
  const el = elements.get(key);
  if (!el) return;
  const { x, y, r } = at;
  el.style.visibility = at.seen ? '' : 'hidden';
  if (!at.seen) return remove_tag(key);
  const name = el.firstElementChild as HTMLElement;
  el.classList.toggle('is-far', at.far);
  el.classList.toggle('is-close', r >= core.closePx);
  const known = size_of(name, at.far);
  const w = known.w || 60;
  const h = known.h || 20;
  // Clear of what surrounds the core, and joined to it by a short pointer.
  const away = r * 1.5 + 9;
  const tries: [number, number, string][] = [
    [away, -h * 0.85, 'right'],
    [away, -h * 0.15, 'right'],
    [-away - w, -h * 0.85, 'left'],
    [-away - w, -h * 0.15, 'left'],
    [-w / 2, r * 1.6 + 6, ''],
    [-w / 2, -r * 2.2 - h, ''],
  ];
  spots.set(key, { x, y, r });
  const names = [...boxes].filter(([k, b]) => k !== key && b.rank < at.rank).map(([, b]) => b.box);
  const cores = [...spots].filter(([k]) => k !== key).map(([, s]): Box => [s.x - s.r, s.y - s.r, s.x + s.r, s.y + s.r]);
  const box_at = (s: readonly [number, number, string]): Box => [x + s[0], y + s[1], x + s[0] + w, y + s[1] + h];
  const free = tries.find((s) => {
    const b = box_at(s);
    return b[0] > 0 && b[2] < size.width && !names.some((o) => overlaps(b, o)) && !cores.some((o) => overlaps(b, o));
  });
  const spot = free ?? tries[0];
  const shown = !!free || at.must;
  name.style.visibility = at.seen && shown ? '' : 'hidden';
  name.dataset.side = spot[2];
  const box = box_at(spot);
  if (shown) boxes.set(key, { rank: at.rank, box });
  else boxes.delete(key);
  // File labels give way to the core and to its name.
  const round: Box = [x - r * 1.4, y - r * 1.4, x + r * 1.4, y + r * 1.4];
  taken.set(key, [...round]);
  if (shown) taken.set(`${key} name`, [...box]);
  else taken.delete(`${key} name`);
  el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
  name.style.transform = `translate(${spot[0].toFixed(1)}px, ${spot[1].toFixed(1)}px)`;
  el.classList.toggle('is-left', x > size.width - 300);
  el.classList.toggle('is-up', y > size.height - 190);
}

/** A core's name: a real button in the layer over the canvas, so that everything on a core works from the keyboard. */
export function MarkerTag({
  id,
  className,
  label,
  facts,
  menu,
  on_open,
  on_locate,
  children,
}: {
  id: string;
  className: string;
  /** What a screen reader says. */
  label: string;
  /** The card: pairs of a word and what it is. */
  facts: readonly (readonly [string, ReactNode])[];
  menu: () => MenuItem[];
  on_open: () => void;
  on_locate: () => void;
  children: ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  const pointer = pointer_actions(id, { open: on_open, locate: on_locate, menu, label });
  const open = useCore((s) => s.hovered === id || s.focused === id);
  useEffect(() => {
    if (el.current) elements.set(id, el.current);
    return () => {
      elements.delete(id);
      remove_tag(id);
      const { hovered, focused } = useCore.getState();
      if (hovered === id || focused === id)
        useCore.setState({ hovered: hovered === id ? null : hovered, focused: focused === id ? null : focused });
    };
  }, [id]);
  return (
    <div ref={el} className={`core-tag ${className}`} style={{ visibility: 'hidden' }}>
      <button
        className="agent-tag"
        aria-label={label}
        aria-describedby={open ? `card ${id}`.replace(/\W/g, '-') : undefined}
        aria-haspopup="menu"
        // The keyboard has no double-click: Enter opens at once.
        onClick={(e) => (e.detail ? pointer.on_click() : on_open())}
        onDoubleClick={pointer.on_double_click}
        onKeyDown={(e: KeyboardEvent) => {
          if (e.key.toLowerCase() !== 'f' || e.ctrlKey || e.metaKey || e.altKey) return;
          e.preventDefault();
          e.stopPropagation();
          on_locate();
        }}
        onContextMenu={(e: MouseEvent<HTMLButtonElement>) => open_from_event(e, label, menu())}
        onPointerEnter={() => useCore.setState({ hovered: id })}
        onPointerLeave={() => useCore.setState({ hovered: null })}
        onFocus={(e) => e.currentTarget.matches(':focus-visible') && useCore.setState({ focused: id })}
        onBlur={() => useCore.setState({ focused: null })}
      >
        {children}
      </button>
      {open && (
        <div className="core-card" role="tooltip" id={`card ${id}`.replace(/\W/g, '-')}>
          <dl>
            {facts.map(([word, what]) => (
              <div key={word}>
                <dt>{word}</dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

const CLICK_MS = 220;
let click: ReturnType<typeof setTimeout> | undefined;

/** Click opens, double-click goes there: opening may change the view, so it waits to see whether a second click comes. */
export const pointer_actions = (
  id: string,
  on: { open(): void; locate(): void; menu(): MenuItem[]; label: string },
) => ({
  on_click() {
    clearTimeout(click);
    click = setTimeout(() => on.open(), CLICK_MS);
  },
  on_double_click() {
    clearTimeout(click);
    on.locate();
  },
  on_context_menu(e: { clientX: number; clientY: number; preventDefault(): void; currentTarget: Element }) {
    open_from_event(e, on.label, on.menu());
  },
  on_over: () => useCore.setState({ hovered: id }),
  on_out: () => useCore.setState({ hovered: null }),
});
