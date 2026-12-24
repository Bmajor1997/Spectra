import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { SHORTCUTS, type Shortcut } from './shortcuts';

export const useShortcutsDialog = create<{ open: boolean; set(open: boolean): void }>((set) => ({
  open: false,
  set: (open) => set({ open }),
}));

const GROUPS: Shortcut['group'][] = ['General', 'Workspaces', 'Live Explorer', 'Editor', 'Menus'];
const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

/** Every shortcut under its group. In this dialog and in Settings. */
export function ShortcutList() {
  return (
    <>
      {GROUPS.map((g) => (
        <section key={g}>
          <h3 className="kbd-ref__group">{g}</h3>
          <dl className="kbd-ref__list">
            {SHORTCUTS.filter((s) => s.group === g).map((s) => (
              <div key={s.keys} className="kbd-ref__row">
                <dt>
                  <kbd className="palette__keys">{s.keys}</kbd>
                </dt>
                <dd>{s.what}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </>
  );
}

/** Ctrl+/ or ?: every keyboard shortcut, from the same list the handler uses. */
export function ShortcutsDialog() {
  const open = useShortcutsDialog((s) => s.open);
  const close = () => useShortcutsDialog.getState().set(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement;
    ref.current?.focus();
    // Escape closes it even if focus has left the dialog.
    const on_key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') useShortcutsDialog.getState().set(false);
    };
    window.addEventListener('keydown', on_key);
    return () => {
      window.removeEventListener('keydown', on_key);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="palette-backdrop" onMouseDown={close}>
      <div
        ref={ref}
        className="palette kbd-ref"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape' || ((e.ctrlKey || e.metaKey) && e.key === '/')) {
            e.preventDefault();
            close();
          }
        }}
      >
        <div className="kbd-ref__head">
          <h2 className="panel__title">Keyboard shortcuts</h2>
          <span className="muted">{isMac ? 'Ctrl means Cmd on macOS.' : ''}</span>
          <button className="icon-btn" onClick={close} aria-label="Close keyboard shortcuts">
            ×
          </button>
        </div>
        <div className="kbd-ref__body">
          <ShortcutList />
        </div>
      </div>
    </div>
  );
}
