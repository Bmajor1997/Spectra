import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { bridge, type AgentKind } from '../bridge';
import { ACTION_LABEL, actions_for, draft_for, type Subject } from '../agents/contextual';
import { AGENT_NAME } from '../agents/conversation';
import { useAgents } from '../state/agents';
import { copy_text } from '../state/clipboard';

export type MenuItem =
  | { label: string; run: () => void; disabled?: boolean; hint?: string; keys?: string }
  | { heading: string }
  | { separator: true };

interface MenuState {
  menu: { x: number; y: number; label: string; items: MenuItem[]; opener: Element | null } | null;
  open(x: number, y: number, label: string, items: MenuItem[]): void;
  close(): void;
}

export const useContextMenu = create<MenuState>((set) => ({
  menu: null,
  open: (x, y, label, items) => set({ menu: { x, y, label, items, opener: document.activeElement } }),
  close: () => set({ menu: null }),
}));

/**
 * Open a menu from a contextmenu event. Opened from the keyboard (Shift+F10
 * or the Menu key), the event has no pointer position: the menu opens at the
 * element instead.
 */
export function open_from_event(
  e: { clientX: number; clientY: number; preventDefault(): void; currentTarget: Element },
  label: string,
  items: MenuItem[],
) {
  e.preventDefault();
  let { clientX: x, clientY: y } = e;
  if (x === 0 && y === 0) {
    const r = e.currentTarget.getBoundingClientRect();
    x = r.left + 12;
    y = r.bottom;
  }
  useContextMenu.getState().open(x, y, label, items);
}

const AGENTS: AgentKind[] = ['claude-code', 'codex'];

/**
 * "Ask Claude Code / Ask Codex" sections for a subject. Each action writes a
 * draft in the agent console; nothing is sent until the developer presses Send.
 * An agent whose CLI was not found is listed but disabled.
 */
export function agent_items(subject: Subject): MenuItem[] {
  const found = useAgents.getState().availability;
  const out: MenuItem[] = [];
  for (const agent of AGENTS) {
    const missing = found !== null && !found.some((a) => a.agent === agent && a.found);
    const why = !bridge.canRunAgents ? 'needs the desktop app' : missing ? 'not installed' : undefined;
    out.push({ separator: true }, { heading: `Ask ${AGENT_NAME[agent]}` });
    for (const action of actions_for(subject))
      out.push({
        label: `${ACTION_LABEL[action]}…`,
        disabled: !!why,
        hint: why,
        run: () => useAgents.getState().ask_about(agent, draft_for(action, subject)),
      });
  }
  return out;
}

export const copy_item = (label: string, text: string): MenuItem => ({
  label,
  run: () => void copy_text(text),
});

/** The open context menu, if any. Arrow keys, Home/End, Enter and Escape work; focus returns on close. */
export function ContextMenu() {
  const menu = useContextMenu((s) => s.menu);
  const close = useContextMenu((s) => s.close);
  const ref = useRef<HTMLUListElement>(null);
  const [pos, set_pos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!menu || !ref.current) return set_pos(null);
    const r = ref.current.getBoundingClientRect();
    set_pos({
      left: Math.max(4, Math.min(menu.x, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(menu.y, window.innerHeight - r.height - 4)),
    });
    // After this frame: a right-click focuses the clicked element once the menu has opened.
    const el = ref.current;
    const id = requestAnimationFrame(() => el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus());
    return () => cancelAnimationFrame(id);
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const dismiss = () => close();
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
      // Back to where the menu was opened from, unless an action moved focus on purpose.
      const now = document.activeElement;
      if ((!now || now === document.body) && menu.opener instanceof HTMLElement && menu.opener.isConnected)
        menu.opener.focus();
    };
  }, [menu, close]);

  if (!menu) return null;
  const move = (step: number | 'first' | 'last') => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    if (!buttons.length) return;
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      step === 'first' ? 0 : step === 'last' ? buttons.length - 1 : (at + step + buttons.length) % buttons.length;
    buttons[next].focus();
  };
  // Leading and doubled separators are dropped.
  const items = menu.items.filter(
    (it, i, all) => !('separator' in it) || (i > 0 && i < all.length - 1 && !('separator' in all[i - 1])),
  );
  return (
    <ul
      ref={ref}
      className="ctx"
      role="menu"
      aria-label={menu.label}
      style={pos ?? { left: menu.x, top: menu.y, visibility: 'hidden' }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'ArrowDown') move(1);
        else if (e.key === 'ArrowUp') move(-1);
        else if (e.key === 'Home') move('first');
        else if (e.key === 'End') move('last');
        else if (e.key === 'Escape' || e.key === 'Tab') close();
        else return;
        e.preventDefault();
      }}
    >
      {items.map((it, i) =>
        'separator' in it ? (
          <li key={i} role="separator" className="ctx__sep" />
        ) : 'heading' in it ? (
          <li key={i} role="presentation" className="ctx__heading">
            {it.heading}
          </li>
        ) : (
          <li key={i} role="none">
            <button
              role="menuitem"
              className="ctx__item"
              disabled={it.disabled}
              onClick={() => {
                close();
                it.run();
              }}
            >
              <span>{it.label}</span>
              {(it.hint || it.keys) && <span className="ctx__hint">{it.hint ?? it.keys}</span>}
            </button>
          </li>
        ),
      )}
    </ul>
  );
}
